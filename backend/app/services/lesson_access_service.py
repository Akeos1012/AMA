from typing import Any

from fastapi import HTTPException
from firebase_admin import auth as firebase_auth
from sqlmodel import Session, select

from app.db.models import Class, ClassMembership, ClassTeacherAssignment, Subject, User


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


def student_can_read_lesson(
    session: Session,
    student_uid: str,
    lesson: dict[str, Any],
) -> bool:
    class_id = lesson.get("class_id", "")
    subject_id = lesson.get("subject_id", "")
    if lesson.get("status") != "published":
        return False
    if require_active_class(session, class_id) is None:
        return False
    if require_active_subject(session, subject_id) is None:
        return False

    membership = session.exec(
        select(ClassMembership)
        .where(ClassMembership.class_id == class_id)
        .where(ClassMembership.student_uid == student_uid)
        .where(ClassMembership.status == "active")
        .limit(1)
    ).first()
    return membership is not None and has_active_assignment(session, class_id, subject_id)
