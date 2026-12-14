import uuid
from datetime import datetime, timezone
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException
from firebase_admin import auth as firebase_auth
from pydantic import BaseModel, Field
from sqlmodel import Session, select

from app.api.auth import require_admin
from app.db.models import Subject, User
from app.db.session import get_session

router = APIRouter()

GradeLevel = Literal[
    "Grade 1",
    "Grade 2",
    "Grade 3",
    "Grade 4",
    "Grade 5",
    "Grade 6",
]
SubjectStatus = Literal["active", "inactive"]


class CreateSubjectRequest(BaseModel):
    name: str
    code: str
    description: str = ""
    grade_levels: list[GradeLevel]
    status: SubjectStatus = "active"
    teacher_ids: list[str] = Field(default_factory=list)


class UpdateSubjectRequest(BaseModel):
    name: str | None = None
    code: str | None = None
    description: str | None = None
    grade_levels: list[GradeLevel] | None = None
    status: SubjectStatus | None = None
    add_teacher_ids: list[str] = Field(default_factory=list)
    remove_teacher_ids: list[str] = Field(default_factory=list)


def normalize_subject_name(value: str) -> str:
    name = value.strip()
    if not name:
        raise HTTPException(status_code=422, detail="Subject name is required.")
    return name


def normalize_subject_code(value: str) -> str:
    code = value.strip().upper()
    if not code:
        raise HTTPException(status_code=422, detail="Subject code is required.")
    return code


def validate_grade_levels(grade_levels: list[str]) -> list[str]:
    cleaned = list(dict.fromkeys(grade_levels))
    if not cleaned:
        raise HTTPException(
            status_code=422,
            detail="Select at least one applicable grade level.",
        )
    return cleaned


def validate_teacher_ids(session: Session, teacher_ids: list[str]) -> list[str]:
    cleaned = list(dict.fromkeys(teacher_id.strip() for teacher_id in teacher_ids))
    if any(not teacher_id for teacher_id in cleaned):
        raise HTTPException(status_code=422, detail="Teacher IDs must not be empty.")

    for teacher_id in cleaned:
        try:
            user = firebase_auth.get_user(teacher_id)
        except firebase_auth.UserNotFoundError:
            raise HTTPException(
                status_code=422,
                detail="One or more selected teachers could not be found.",
            ) from None

        profile = session.get(User, teacher_id)
        if (
            user.disabled
            or (user.custom_claims or {}).get("role") != "teacher"
            or profile is None
            or profile.role != "teacher"
            or profile.status != "active"
        ):
            raise HTTPException(
                status_code=422,
                detail="Only active teacher accounts can be assigned to subjects.",
            )

    return cleaned


def ensure_unique_code(
    session: Session, code: str, excluded_subject_id: str | None = None
):
    statement = select(Subject).where(Subject.code == code)
    for subject in session.exec(statement):
        if subject.id == excluded_subject_id:
            continue
        raise HTTPException(
            status_code=409,
            detail="A subject with this code already exists.",
        )


def subject_response(subject: Subject) -> dict[str, Any]:
    return {
        "id": subject.id,
        "name": subject.name,
        "code": subject.code,
        "description": subject.description or "",
        "grade_levels": subject.grade_levels,
        "status": subject.status,
        "teacher_ids": subject.teacher_ids,
        "created_at": subject.created_at.isoformat() if subject.created_at else None,
        "updated_at": subject.updated_at.isoformat() if subject.updated_at else None,
    }


@router.get("/admin/subjects")
def list_subjects(
    decoded_token: dict[str, Any] = Depends(require_admin),
    session: Session = Depends(get_session),
) -> list[dict[str, Any]]:
    subjects = session.exec(select(Subject)).all()
    return sorted(
        (subject_response(subject) for subject in subjects),
        key=lambda subject: subject["name"].lower(),
    )


@router.post("/admin/subjects")
def create_subject(
    data: CreateSubjectRequest,
    decoded_token: dict[str, Any] = Depends(require_admin),
    session: Session = Depends(get_session),
) -> dict[str, Any]:
    name = normalize_subject_name(data.name)
    code = normalize_subject_code(data.code)
    grade_levels = validate_grade_levels(data.grade_levels)
    teacher_ids = validate_teacher_ids(session, data.teacher_ids)
    ensure_unique_code(session, code)

    now = datetime.now(timezone.utc)
    subject = Subject(
        id=str(uuid.uuid4()),
        name=name,
        code=code,
        description=data.description.strip(),
        grade_levels=grade_levels,
        status=data.status,
        teacher_ids=teacher_ids,
        created_at=now,
        updated_at=now,
    )
    session.add(subject)
    session.commit()
    session.refresh(subject)
    return subject_response(subject)


@router.patch("/admin/subjects/{subject_id}")
def update_subject(
    subject_id: str,
    data: UpdateSubjectRequest,
    decoded_token: dict[str, Any] = Depends(require_admin),
    session: Session = Depends(get_session),
) -> dict[str, Any]:
    changes = data.dict(exclude_unset=True)
    add_teacher_ids = validate_teacher_ids(session, data.add_teacher_ids)
    remove_teacher_ids = list(dict.fromkeys(data.remove_teacher_ids))

    if set(add_teacher_ids) & set(remove_teacher_ids):
        raise HTTPException(
            status_code=422,
            detail="A teacher cannot be added and removed in the same update.",
        )

    changes.pop("add_teacher_ids", None)
    changes.pop("remove_teacher_ids", None)

    if "name" in changes:
        if changes["name"] is None:
            raise HTTPException(status_code=422, detail="Subject name is required.")
        changes["name"] = normalize_subject_name(changes["name"])

    if "code" in changes:
        if changes["code"] is None:
            raise HTTPException(status_code=422, detail="Subject code is required.")
        changes["code"] = normalize_subject_code(changes["code"])
        ensure_unique_code(session, changes["code"], subject_id)

    if "description" in changes:
        if changes["description"] is None:
            raise HTTPException(status_code=422, detail="Description cannot be null.")
        changes["description"] = changes["description"].strip()

    if "grade_levels" in changes:
        if changes["grade_levels"] is None:
            raise HTTPException(
                status_code=422,
                detail="Select at least one applicable grade level.",
            )
        changes["grade_levels"] = validate_grade_levels(changes["grade_levels"])

    if "status" in changes and changes["status"] is None:
        raise HTTPException(status_code=422, detail="Subject status is required.")

    if not changes and not add_teacher_ids and not remove_teacher_ids:
        raise HTTPException(status_code=422, detail="No subject changes were provided.")

    # select(...).with_for_update() takes the row lock that Firestore's
    # transaction previously provided, for the duration of this request.
    subject = session.exec(
        select(Subject).where(Subject.id == subject_id).with_for_update()
    ).first()
    if subject is None:
        raise HTTPException(status_code=404, detail="Subject not found.")

    teacher_ids = set(subject.teacher_ids)
    teacher_ids.update(add_teacher_ids)
    teacher_ids.difference_update(remove_teacher_ids)

    for field, value in changes.items():
        setattr(subject, field, value)
    subject.teacher_ids = sorted(teacher_ids)
    subject.updated_at = datetime.now(timezone.utc)

    session.add(subject)
    session.commit()
    session.refresh(subject)
    return subject_response(subject)
