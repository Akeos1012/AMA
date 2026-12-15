import uuid
from datetime import datetime, timezone
from typing import Any

from fastapi import HTTPException
from pydantic import ValidationError
from sqlmodel import Session, select

from app.db.models import Lesson
from app.models.lesson import (
    LessonCreateRequest,
    LessonResponse,
    LessonUpdateRequest,
)
from app.services.lesson_access_service import (
    require_teacher_lesson_access,
    student_active_class_ids,
    student_can_read_lesson,
    teacher_can_manage_lesson,
)
from app.services.module_service import require_lesson_module_match
from app.services.section_service import (
    delete_sections,
    get_sections,
    normalize_sections,
    owners_in_sections,
    require_teacher_sections,
    set_sections,
)
from app.validation.lesson_validation import (
    validate_document_id,
    validate_publishable_lesson,
)


def aware_datetime(value: Any, field_name: str) -> datetime:
    if not isinstance(value, datetime):
        raise HTTPException(
            status_code=500,
            detail=f"Stored lesson {field_name} timestamp is invalid.",
        )
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def lesson_snapshot(session: Session, lesson_id: str) -> tuple[Lesson, dict[str, Any]]:
    validate_document_id(lesson_id, "lesson ID")
    record = session.get(Lesson, lesson_id)
    if record is None:
        raise HTTPException(status_code=404, detail="Lesson not found.")
    return record, record.model_dump()


def lesson_sections(session: Session, lesson_id: str, primary_class_id: str) -> list[str]:
    return get_sections(session, "lesson", lesson_id, primary_class_id)


def lesson_response(
    lesson_id: str,
    data: dict[str, Any],
    class_ids: list[str] | None = None,
) -> LessonResponse:
    response_data = dict(data)
    response_data.update(
        {
            "id": lesson_id,
            "class_ids": class_ids or [],
            "created_at": aware_datetime(data.get("created_at"), "created_at"),
            "updated_at": aware_datetime(
                data.get("updated_at") or data.get("created_at"), "updated_at"
            ),
            "published_at": (
                aware_datetime(data["published_at"], "published_at")
                if data.get("published_at") is not None
                else None
            ),
        }
    )
    try:
        return LessonResponse.model_validate(response_data)
    except (TypeError, ValidationError):
        raise HTTPException(
            status_code=500,
            detail="Stored lesson data is invalid.",
        ) from None


def teacher_lesson_response(session: Session, record: Lesson) -> LessonResponse:
    return lesson_response(
        record.id,
        record.model_dump(),
        lesson_sections(session, record.id, record.class_id),
    )


def create_lesson(
    session: Session,
    data: LessonCreateRequest,
    teacher_uid: str,
) -> LessonResponse:
    class_ids = normalize_sections(data.class_id, data.class_ids)
    if not teacher_can_manage_lesson(
        session,
        teacher_uid,
        class_ids[0],
        data.subject_id,
    ):
        raise HTTPException(
            status_code=403,
            detail="You are not authorized for this class and subject.",
        )
    require_teacher_sections(session, teacher_uid, data.subject_id, class_ids)

    if data.module_id is not None:
        require_lesson_module_match(
            session, data.module_id, teacher_uid, data.subject_id, class_ids
        )

    now = datetime.now(timezone.utc)
    record = Lesson(
        id=str(uuid.uuid4()),
        teacher_id=teacher_uid,
        class_id=class_ids[0],
        subject_id=data.subject_id,
        module_id=data.module_id,
        title=data.title,
        topic=data.topic,
        learning_objectives=data.learning_objectives,
        status="draft",
        content=data.content.model_dump(),
        published_at=None,
        created_at=now,
        updated_at=now,
    )
    session.add(record)
    session.flush()
    set_sections(session, "lesson", record.id, class_ids)
    session.commit()
    session.refresh(record)
    return teacher_lesson_response(session, record)


def list_lessons(
    session: Session,
    role: str,
    uid: str,
) -> list[LessonResponse]:
    if role == "teacher":
        records = session.exec(
            select(Lesson).where(Lesson.teacher_id == uid)
        ).all()
        return [
            teacher_lesson_response(session, record)
            for record in records
            if teacher_can_manage_lesson(
                session,
                uid,
                record.class_id,
                record.subject_id,
            )
        ]

    active_class_ids = student_active_class_ids(session, uid)
    if not active_class_ids:
        return []
    # Lessons published to any of the student's sections, plus any older
    # lesson whose only section is still its primary class.
    candidate_ids = owners_in_sections(session, "lesson", active_class_ids)
    candidate_ids |= set(
        session.exec(
            select(Lesson.id).where(Lesson.class_id.in_(active_class_ids))
        ).all()
    )
    if not candidate_ids:
        return []

    records = session.exec(
        select(Lesson)
        .where(Lesson.id.in_(candidate_ids))
        .where(Lesson.status == "published")
    ).all()
    lessons: dict[str, LessonResponse] = {}
    for record in records:
        data = record.model_dump()
        if student_can_read_lesson(session, uid, data, active_class_ids):
            lessons[record.id] = lesson_response(record.id, data)
    return sorted(lessons.values(), key=lambda lesson: lesson.id)


def get_lesson(
    session: Session,
    lesson_id: str,
    data: dict[str, Any],
    role: str,
    uid: str,
) -> LessonResponse:
    if role == "teacher":
        if data.get("teacher_id") != uid:
            raise HTTPException(status_code=404, detail="Lesson not found.")
        require_teacher_lesson_access(session, uid, data)
        return lesson_response(
            lesson_id,
            data,
            lesson_sections(session, lesson_id, data.get("class_id", "")),
        )
    if not student_can_read_lesson(session, uid, data):
        raise HTTPException(status_code=404, detail="Lesson not found.")
    return lesson_response(lesson_id, data)


def update_lesson(
    session: Session,
    lesson_id: str,
    data: LessonUpdateRequest,
    teacher_uid: str,
) -> LessonResponse:
    lesson_id = validate_document_id(lesson_id, "lesson ID")
    record, current_data = lesson_snapshot(session, lesson_id)
    if current_data.get("teacher_id") != teacher_uid:
        raise HTTPException(status_code=404, detail="Lesson not found.")
    require_teacher_lesson_access(session, teacher_uid, current_data)

    changes = data.model_dump(exclude_unset=True)
    requested_sections = changes.pop("class_ids", None)
    destination_subject_id = changes.get(
        "subject_id",
        current_data.get("subject_id", ""),
    )
    validate_document_id(destination_subject_id, "subject ID")

    if requested_sections is not None:
        # The primary section is the requested class_id when it's selected,
        # otherwise the first selected section.
        primary = (
            changes["class_id"] if changes["class_id"] in requested_sections else None
        )
        class_ids = normalize_sections(primary, requested_sections)
    else:
        class_ids = normalize_sections(changes["class_id"], None)
    changes["class_id"] = class_ids[0]

    if not teacher_can_manage_lesson(
        session,
        teacher_uid,
        class_ids[0],
        destination_subject_id,
    ):
        raise HTTPException(
            status_code=403,
            detail="You are not authorized for this class and subject.",
        )
    require_teacher_sections(session, teacher_uid, destination_subject_id, class_ids)

    destination_module_id = changes.get("module_id", current_data.get("module_id"))
    if destination_module_id is not None:
        require_lesson_module_match(
            session,
            destination_module_id,
            teacher_uid,
            destination_subject_id,
            class_ids,
        )

    if "content" in changes and changes["content"] is not None:
        content = changes["content"]
        changes["content"] = (
            content.model_dump() if hasattr(content, "model_dump") else content
        )

    for field, value in changes.items():
        setattr(record, field, value)
    record.updated_at = datetime.now(timezone.utc)
    session.add(record)
    set_sections(session, "lesson", record.id, class_ids)
    session.commit()
    session.refresh(record)
    return teacher_lesson_response(session, record)


def set_publication_status(
    session: Session,
    lesson_id: str,
    teacher_uid: str,
    published: bool,
) -> LessonResponse:
    lesson_id = validate_document_id(lesson_id, "lesson ID")
    record, current_data = lesson_snapshot(session, lesson_id)
    if current_data.get("teacher_id") != teacher_uid:
        raise HTTPException(status_code=404, detail="Lesson not found.")
    require_teacher_lesson_access(session, teacher_uid, current_data)
    if published:
        validate_publishable_lesson(current_data)

    now = datetime.now(timezone.utc)
    record.status = "published" if published else "draft"
    record.published_at = now if published else None
    record.updated_at = now
    session.add(record)
    session.commit()
    session.refresh(record)
    return teacher_lesson_response(session, record)


def delete_lesson(
    session: Session,
    lesson_id: str,
    teacher_uid: str,
) -> None:
    lesson_id = validate_document_id(lesson_id, "lesson ID")
    record, current_data = lesson_snapshot(session, lesson_id)
    if current_data.get("teacher_id") != teacher_uid:
        raise HTTPException(status_code=404, detail="Lesson not found.")
    require_teacher_lesson_access(session, teacher_uid, current_data)
    delete_sections(session, "lesson", record.id)
    session.flush()
    session.delete(record)
    session.commit()
