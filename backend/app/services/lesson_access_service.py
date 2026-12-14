from typing import Any

from fastapi import HTTPException
from firebase_admin import auth as firebase_auth
from sqlmodel import Session, select

from app.db.models import (
    Class,
    ClassMembership,
    ClassTeacherAssignment,
    LessonModule,
    LessonSection,
    ModuleSection,
    Subject,
    User,
)


def validate_active_account(
    session: Session,
    uid: str,
    role: str,
) -> dict[str, Any]:
    profile = session.get(User, uid)
    if profile is None:
        raise HTTPException(status_code=403, detail="An active account is required.")

    try:
        account = firebase_auth.get_user(uid)
    except firebase_auth.UserNotFoundError:
        raise HTTPException(
            status_code=403,
            detail="An active account is required.",
        ) from None

    if account.disabled or profile.status != "active" or profile.role != role:
        raise HTTPException(status_code=403, detail="An active account is required.")
    return profile.model_dump()


def require_active_class(session: Session, class_id: str) -> dict[str, Any] | None:
    record = session.get(Class, class_id)
    if record is None or record.status != "active":
        return None
    return record.model_dump()


def require_active_subject(session: Session, subject_id: str) -> dict[str, Any] | None:
    record = session.get(Subject, subject_id)
    if record is None or record.status != "active":
        return None
    return record.model_dump()


def has_active_assignment(
    session: Session,
    class_id: str,
    subject_id: str,
    teacher_uid: str | None = None,
) -> bool:
    statement = (
        select(ClassTeacherAssignment)
        .where(ClassTeacherAssignment.class_id == class_id)
        .where(ClassTeacherAssignment.subject_id == subject_id)
        .where(ClassTeacherAssignment.status == "active")
    )
    if teacher_uid is not None:
        statement = statement.where(ClassTeacherAssignment.teacher_uid == teacher_uid)
    return session.exec(statement.limit(1)).first() is not None


def teacher_can_manage_lesson(
    session: Session,
    teacher_uid: str,
    class_id: str,
    subject_id: str,
) -> bool:
    if require_active_class(session, class_id) is None:
        return False
    subject = require_active_subject(session, subject_id)
    if subject is None:
        return False
    teacher_ids = subject.get("teacher_ids", [])
    return (
        isinstance(teacher_ids, (list, tuple))
        and teacher_uid in teacher_ids
        and has_active_assignment(session, class_id, subject_id, teacher_uid)
    )


def require_teacher_lesson_access(
    session: Session,
    teacher_uid: str,
    lesson: dict[str, Any],
) -> None:
    if not teacher_can_manage_lesson(
        session,
        teacher_uid,
        lesson.get("class_id", ""),
        lesson.get("subject_id", ""),
    ):
        raise HTTPException(
            status_code=403,
            detail="You are not authorized to manage this lesson.",
        )


def _stored_sections(session: Session, table: Any, column: str, owner_id: Any) -> set[str]:
    if not isinstance(owner_id, str) or not owner_id:
        return set()
    return set(
        session.exec(
            select(table.class_id).where(getattr(table, column) == owner_id)
        ).all()
    )


def module_audience_class_ids(session: Session, module_id: str) -> set[str]:
    """Sections a module reaches; empty while the module is a draft."""
    module = session.get(LessonModule, module_id)
    if module is None or module.status != "published":
        return set()
    return _stored_sections(
        session, ModuleSection, "module_id", module_id
    ) or {module.class_id}


def lesson_audience_class_ids(session: Session, lesson: dict[str, Any]) -> set[str]:
    """Sections a published lesson reaches: its own sections, narrowed to its
    module's sections when it belongs to a module. Empty if the module is a
    draft. Does not check the lesson's own status."""
    lesson_sections = _stored_sections(
        session, LessonSection, "lesson_id", lesson.get("id")
    ) or {lesson.get("class_id", "")}

    module_id = lesson.get("module_id")
    if module_id is None:
        return lesson_sections
    return lesson_sections & module_audience_class_ids(session, module_id)


def student_active_class_ids(session: Session, student_uid: str) -> set[str]:
    memberships = session.exec(
        select(ClassMembership)
        .where(ClassMembership.student_uid == student_uid)
        .where(ClassMembership.status == "active")
    ).all()
    return {
        membership.class_id
        for membership in memberships
        if require_active_class(session, membership.class_id) is not None
    }


def student_can_read_lesson(
    session: Session,
    student_uid: str,
    lesson: dict[str, Any],
    student_class_ids: set[str] | None = None,
) -> bool:
    subject_id = lesson.get("subject_id", "")
    if lesson.get("status") != "published":
        return False
    if require_active_subject(session, subject_id) is None:
        return False

    if student_class_ids is None:
        student_class_ids = student_active_class_ids(session, student_uid)
    shared = lesson_audience_class_ids(session, lesson) & student_class_ids
    return any(
        has_active_assignment(session, class_id, subject_id) for class_id in shared
    )
