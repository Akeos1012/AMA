import uuid
from datetime import datetime, timezone
from typing import Any

from fastapi import HTTPException
from pydantic import ValidationError
from sqlmodel import Session, select

from app.db.models import ClassMembership, Lesson
from app.models.lesson import (
    LessonCreateRequest,
    LessonResponse,
    LessonUpdateRequest,
)
from app.services.lesson_access_service import (
    require_active_class,
    require_teacher_lesson_access,
    student_can_read_lesson,
    teacher_can_manage_lesson,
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


def lesson_response(lesson_id: str, data: dict[str, Any]) -> LessonResponse:
    response_data = dict(data)
    response_data.update(
        {
            "id": lesson_id,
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


def create_lesson(
    session: Session,
    data: LessonCreateRequest,
    teacher_uid: str,
) -> LessonResponse:
    if not teacher_can_manage_lesson(
        session,
        teacher_uid,
        data.class_id,
        data.subject_id,
    ):
        raise HTTPException(
            status_code=403,
            detail="You are not authorized for this class and subject.",
        )

    now = datetime.now(timezone.utc)
    record = Lesson(
        id=str(uuid.uuid4()),
        teacher_id=teacher_uid,
        class_id=data.class_id,
        subject_id=data.subject_id,
        title=data.title,
        topic=data.topic,
        status="draft",
        content=data.content.model_dump(),
        published_at=None,
        created_at=now,
        updated_at=now,
    )
    session.add(record)
    session.commit()
    session.refresh(record)
    return lesson_response(record.id, record.model_dump())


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
            lesson_response(record.id, record.model_dump())
            for record in records
            if teacher_can_manage_lesson(
                session,
                uid,
                record.class_id,
                record.subject_id,
            )
        ]

    memberships = session.exec(
        select(ClassMembership)
        .where(ClassMembership.student_uid == uid)
        .where(ClassMembership.status == "active")
    ).all()
    active_class_ids = {
        membership.class_id
        for membership in memberships
        if require_active_class(session, membership.class_id) is not None
    }

    lessons: dict[str, LessonResponse] = {}
    for class_id in active_class_ids:
        records = session.exec(
            select(Lesson)
            .where(Lesson.class_id == class_id)
            .where(Lesson.status == "published")
        ).all()
        for record in records:
            data = record.model_dump()
            if student_can_read_lesson(session, uid, data):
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
    elif not student_can_read_lesson(session, uid, data):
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
    destination_class_id = changes["class_id"]
    destination_subject_id = changes.get(
        "subject_id",
        current_data.get("subject_id", ""),
    )
    validate_document_id(destination_class_id, "class ID")
    validate_document_id(destination_subject_id, "subject ID")
    if not teacher_can_manage_lesson(
        session,
        teacher_uid,
        destination_class_id,
        destination_subject_id,
    ):
        raise HTTPException(
            status_code=403,
            detail="You are not authorized for this class and subject.",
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
    session.commit()
    session.refresh(record)
    return lesson_response(lesson_id, record.model_dump())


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
    return lesson_response(lesson_id, record.model_dump())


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
    session.delete(record)
    session.commit()
