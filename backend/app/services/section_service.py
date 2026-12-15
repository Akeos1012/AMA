"""Shared helpers for publishing modules, lessons and quizzes to many sections.

A "section" is a Class row (grade level + section). Each owner keeps a
primary class id on its own row; the *_sections tables hold the full set,
primary included.
"""

from typing import Iterable

from fastapi import HTTPException
from sqlmodel import Session, select

from app.db.models import ActivitySection, LessonSection, ModuleSection, QuizSection
from app.services.lesson_access_service import teacher_can_manage_lesson
from app.validation.lesson_validation import validate_document_id

MAX_SECTIONS = 50

_TABLES = {
    "module": (ModuleSection, "module_id"),
    "lesson": (LessonSection, "lesson_id"),
    "quiz": (QuizSection, "quiz_id"),
    "activity": (ActivitySection, "activity_id"),
}


def normalize_sections(
    primary_class_id: str | None,
    class_ids: Iterable[str] | None,
) -> list[str]:
    """Return unique section ids in order, primary first when given."""
    ordered: list[str] = []
    for class_id in [primary_class_id, *(class_ids or [])]:
        if class_id and class_id not in ordered:
            ordered.append(validate_document_id(class_id, "class ID"))
    if not ordered:
        raise HTTPException(status_code=422, detail="Select at least one section.")
    if len(ordered) > MAX_SECTIONS:
        raise HTTPException(
            status_code=422,
            detail=f"Select at most {MAX_SECTIONS} sections.",
        )
    return ordered


def require_teacher_sections(
    session: Session,
    teacher_uid: str,
    subject_id: str,
    class_ids: list[str],
) -> None:
    """Every selected section must be one the teacher teaches this subject in."""
    for class_id in class_ids:
        if not teacher_can_manage_lesson(session, teacher_uid, class_id, subject_id):
            raise HTTPException(
                status_code=403,
                detail="You are not authorized for one of the selected sections.",
            )


def get_sections(
    session: Session,
    kind: str,
    owner_id: str,
    fallback_class_id: str | None = None,
) -> list[str]:
    """Section ids for an owner; falls back to its primary class if none stored."""
    table, column = _TABLES[kind]
    rows = session.exec(
        select(table.class_id).where(getattr(table, column) == owner_id)
    ).all()
    class_ids = sorted(set(rows))
    if not class_ids and fallback_class_id:
        return [fallback_class_id]
    if fallback_class_id in class_ids:
        class_ids.remove(fallback_class_id)
        class_ids.insert(0, fallback_class_id)
    return class_ids


def set_sections(
    session: Session,
    kind: str,
    owner_id: str,
    class_ids: list[str],
) -> None:
    """Replace an owner's sections. The caller commits."""
    table, column = _TABLES[kind]
    existing = session.exec(
        select(table).where(getattr(table, column) == owner_id)
    ).all()
    keep = set(class_ids)
    current = set()
    for row in existing:
        if row.class_id in keep:
            current.add(row.class_id)
        else:
            session.delete(row)
    for class_id in class_ids:
        if class_id not in current:
            session.add(table(**{column: owner_id, "class_id": class_id}))


def delete_sections(session: Session, kind: str, owner_id: str) -> None:
    """Remove all of an owner's section rows. The caller commits."""
    table, column = _TABLES[kind]
    for row in session.exec(
        select(table).where(getattr(table, column) == owner_id)
    ).all():
        session.delete(row)


def owners_in_sections(
    session: Session,
    kind: str,
    class_ids: Iterable[str],
) -> set[str]:
    """Owner ids published to any of the given sections."""
    class_ids = list(class_ids)
    if not class_ids:
        return set()
    table, column = _TABLES[kind]
    return set(
        session.exec(
            select(getattr(table, column)).where(table.class_id.in_(class_ids))
        ).all()
    )
