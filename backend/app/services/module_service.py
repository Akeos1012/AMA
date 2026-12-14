import uuid
from datetime import datetime, timezone
from typing import Any

from fastapi import HTTPException
from pydantic import ValidationError
from sqlmodel import Session, select

from app.db.models import Lesson, LessonModule
from app.models.module import (
    ModuleCreateRequest,
    ModuleResponse,
    ModuleUpdateRequest,
)
from app.services.lesson_access_service import teacher_can_manage_lesson
from app.services.section_service import (
    delete_sections,
    get_sections,
    normalize_sections,
    require_teacher_sections,
    set_sections,
)
from app.validation.lesson_validation import validate_document_id


def _aware(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def module_sections(session: Session, record: LessonModule) -> list[str]:
    return get_sections(session, "module", record.id, record.class_id)


def module_response(
    session: Session,
    record: LessonModule,
    *,
    include_sections: bool = True,
) -> ModuleResponse:
    data: dict[str, Any] = record.model_dump()
    data["class_ids"] = module_sections(session, record) if include_sections else []
    data["created_at"] = _aware(record.created_at)
    data["updated_at"] = _aware(record.updated_at or record.created_at)
    data["published_at"] = _aware(record.published_at)
    try:
        return ModuleResponse.model_validate(data)
    except (TypeError, ValidationError):
        raise HTTPException(
            status_code=500, detail="Stored module data is invalid."
        ) from None


def get_teacher_module(
    session: Session,
    module_id: str,
    teacher_uid: str,
) -> LessonModule:
    """Return a module the teacher owns and may still manage, or raise."""
    validate_document_id(module_id, "module ID")
    record = session.get(LessonModule, module_id)
    if record is None or record.teacher_id != teacher_uid:
        raise HTTPException(status_code=404, detail="Module not found.")
    if not teacher_can_manage_lesson(
        session, teacher_uid, record.class_id, record.subject_id
    ):
        raise HTTPException(
            status_code=403,
            detail="You are not authorized to manage this module.",
        )
    return record


def require_lesson_module_match(
    session: Session,
    module_id: str,
    teacher_uid: str,
    subject_id: str,
    lesson_class_ids: list[str],
) -> LessonModule:
    """A lesson may only join a module of the same subject, and only for
    sections the module is published to."""
    record = get_teacher_module(session, module_id, teacher_uid)
    if record.subject_id != subject_id:
        raise HTTPException(
            status_code=422,
            detail="The lesson's subject must match its module.",
        )
    if not set(lesson_class_ids) <= set(module_sections(session, record)):
        raise HTTPException(
            status_code=422,
            detail="A lesson's sections must all belong to its module's sections.",
        )
    return record


def create_module(
    session: Session,
    data: ModuleCreateRequest,
    teacher_uid: str,
) -> ModuleResponse:
    validate_document_id(data.subject_id, "subject ID")
    class_ids = normalize_sections(data.class_id, data.class_ids)
    require_teacher_sections(session, teacher_uid, data.subject_id, class_ids)

    now = datetime.now(timezone.utc)
    record = LessonModule(
        id=str(uuid.uuid4()),
        teacher_id=teacher_uid,
        class_id=class_ids[0],
        subject_id=data.subject_id,
        title=data.title,
        description=(data.description or "").strip() or None,
        position=data.position,
        status="draft",
        published_at=None,
        created_at=now,
        updated_at=now,
    )
    session.add(record)
    session.flush()
    set_sections(session, "module", record.id, class_ids)
    session.commit()
    session.refresh(record)
    return module_response(session, record)


def list_teacher_modules(session: Session, teacher_uid: str) -> list[ModuleResponse]:
    records = session.exec(
        select(LessonModule).where(LessonModule.teacher_id == teacher_uid)
    ).all()
    visible = [
        record
        for record in records
        if teacher_can_manage_lesson(
            session, teacher_uid, record.class_id, record.subject_id
        )
    ]
    visible.sort(key=lambda record: (record.position, _aware(record.created_at)))
    return [module_response(session, record) for record in visible]


def update_module(
    session: Session,
    module_id: str,
    data: ModuleUpdateRequest,
    teacher_uid: str,
) -> ModuleResponse:
    record = get_teacher_module(session, module_id, teacher_uid)
    changes = data.model_dump(exclude_unset=True)

    new_sections = changes.pop("class_ids", None)
    if new_sections is not None:
        # Keep the current primary section when it is still selected.
        primary = record.class_id if record.class_id in new_sections else None
        class_ids = normalize_sections(primary, new_sections)
        require_teacher_sections(session, teacher_uid, record.subject_id, class_ids)
        record.class_id = class_ids[0]
        set_sections(session, "module", record.id, class_ids)

    if "description" in changes:
        changes["description"] = (changes["description"] or "").strip() or None
    for field, value in changes.items():
        setattr(record, field, value)
    record.updated_at = datetime.now(timezone.utc)
    session.add(record)
    session.commit()
    session.refresh(record)
    return module_response(session, record)


def set_module_publication_status(
    session: Session,
    module_id: str,
    teacher_uid: str,
    published: bool,
) -> ModuleResponse:
    record = get_teacher_module(session, module_id, teacher_uid)
    now = datetime.now(timezone.utc)
    record.status = "published" if published else "draft"
    record.published_at = now if published else None
    record.updated_at = now
    session.add(record)
    session.commit()
    session.refresh(record)
    return module_response(session, record)


def delete_module(session: Session, module_id: str, teacher_uid: str) -> None:
    record = get_teacher_module(session, module_id, teacher_uid)
    has_lessons = session.exec(
        select(Lesson.id).where(Lesson.module_id == record.id).limit(1)
    ).first()
    if has_lessons is not None:
        raise HTTPException(
            status_code=409,
            detail="Move or delete this module's lessons before deleting the module.",
        )
    delete_sections(session, "module", record.id)
    session.flush()
    session.delete(record)
    session.commit()


def list_published_modules(
    session: Session,
    module_ids: set[str],
) -> list[ModuleResponse]:
    """Published modules among ids the caller already proved are visible.
    Section lists are omitted so students don't see other sections' ids."""
    if not module_ids:
        return []
    records = session.exec(
        select(LessonModule)
        .where(LessonModule.id.in_(module_ids))
        .where(LessonModule.status == "published")
    ).all()
    records = sorted(
        records, key=lambda record: (record.position, _aware(record.created_at))
    )
    return [
        module_response(session, record, include_sections=False)
        for record in records
    ]
