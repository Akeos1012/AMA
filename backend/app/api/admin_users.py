from typing import Any, Literal

import secrets
import time
from datetime import datetime, timezone

from firebase_admin import auth as firebase_auth

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, EmailStr, ValidationError
from sqlmodel import Session, select

from app.api.auth import require_admin
from app.db.models import User
from app.db.session import get_session

router = APIRouter()


class CreateUserRequest(BaseModel):
    name: str
    email: EmailStr
    role: Literal["student", "teacher", "admin"]
    grade_level: str | None = None
    section: str | None = None
    sex: Literal["boy", "girl"] | None = None
    student_id: str | None = None
    employee_id: str | None = None
    department_subject: str | None = None


class UpdateUserRequest(BaseModel):
    name: str
    email: EmailStr
    role: Literal["student", "teacher", "admin"] | None = None
    disabled: bool | None = None
    student_id: str | None = None
    grade_level: str | None = None
    section: str | None = None
    sex: Literal["boy", "girl"] | None = None
    employee_id: str | None = None
    department_subject: str | None = None


class UserStatusRequest(BaseModel):
    disabled: bool


class PasswordResetTargetResponse(BaseModel):
    email: EmailStr


PASSWORD_RESET_COOLDOWN_SECONDS = 60
password_reset_sent_at: dict[str, float] = {}


@router.get("/admin/users")
def list_users(
    decoded_token: dict[str, Any] = Depends(require_admin),
    session: Session = Depends(get_session),
) -> list[dict[str, Any]]:
    users = []
    auth_users = list(firebase_auth.list_users().iterate_all())
    profiles = {profile.uid: profile for profile in session.exec(select(User))}

    for user in auth_users:
        claims = user.custom_claims or {}
        profile = profiles.get(user.uid)
        users.append(
            {
                "uid": user.uid,
                "email": user.email,
                "display_name": user.display_name or (profile.name if profile else None),
                "disabled": user.disabled,
                "email_verified": user.email_verified,
                "role": claims.get("role"),
                "profile_status": profile.status if profile else None,
                "created_at": user.user_metadata.creation_timestamp,
                "student_id": claims.get("student_id"),
                "employee_id": claims.get("employee_id"),
                "grade_level": profile.grade_level if profile else None,
                "section": profile.section if profile else None,
                "sex": profile.sex if profile else None,
                "department_subject": profile.department_subject if profile else None,
            }
        )

    return users


@router.post(
    "/admin/users/{uid}/password-reset",
    response_model=PasswordResetTargetResponse,
)
def get_password_reset_target(
    uid: str,
    decoded_token: dict[str, Any] = Depends(require_admin),
) -> PasswordResetTargetResponse:
    now = time.monotonic()
    try:
        user = firebase_auth.get_user(uid)
    except firebase_auth.UserNotFoundError:
        raise HTTPException(status_code=404, detail="User account not found.") from None

    role = (user.custom_claims or {}).get("role")
    if role not in {"student", "teacher"}:
        raise HTTPException(
            status_code=403,
            detail="Password resets are only available for student and teacher accounts.",
        )

    try:
        target = PasswordResetTargetResponse.model_validate({"email": user.email})
    except ValidationError:
        raise HTTPException(
            status_code=422,
            detail="The user account does not have a valid registered email address.",
        ) from None
    sent_at = password_reset_sent_at.get(uid)
    if sent_at is not None and now - sent_at < PASSWORD_RESET_COOLDOWN_SECONDS:
        raise HTTPException(
            status_code=429,
            detail="Please wait a minute before sending another reset email.",
        )
    password_reset_sent_at[uid] = now
    return target


def ensure_editable_user(uid: str) -> tuple[Any, dict[str, Any]]:
    try:
        user = firebase_auth.get_user(uid)
    except firebase_auth.UserNotFoundError:
        raise HTTPException(status_code=404, detail="User account not found.") from None
    claims = user.custom_claims or {}
    if claims.get("role") not in {"student", "teacher", "admin"}:
        raise HTTPException(status_code=400, detail="Unsupported user role.")
    return user, claims


def active_admin_count(session: Session) -> int:
    statement = select(User).where(User.role == "admin", User.status == "active")
    return len(session.exec(statement).all())


def check_duplicate_user_id(
    session: Session, role: str, value: str, except_uid: str
) -> None:
    field = User.student_id if role == "student" else User.employee_id
    statement = select(User).where(field == value)
    for user in session.exec(statement):
        if user.uid == except_uid:
            continue
        label = "Student ID" if role == "student" else "Employee ID"
        raise HTTPException(
            status_code=409,
            detail=f"A user with this {label} already exists.",
        )


@router.patch("/admin/users/{uid}")
def update_user(
    uid: str,
    data: UpdateUserRequest,
    decoded_token: dict[str, Any] = Depends(require_admin),
    session: Session = Depends(get_session),
) -> dict[str, Any]:
    user, claims = ensure_editable_user(uid)
    old_role = claims["role"]
    role = data.role or old_role
    admin_uid = decoded_token["uid"]

    if uid == admin_uid and role != old_role:
        raise HTTPException(
            status_code=403,
            detail="You cannot change your own role.",
        )
    if uid == admin_uid and data.disabled is True:
        raise HTTPException(
            status_code=403,
            detail="You can't deactivate your own account.",
        )
    if old_role == "admin" and role != "admin" and active_admin_count(session) <= 1:
        raise HTTPException(
            status_code=409,
            detail="At least one active admin is required.",
        )

    profile_updates: dict[str, Any] = {
        "name": data.name.strip(),
        "email": str(data.email),
        "role": role,
    }
    user_updates: dict[str, Any] = {
        "display_name": data.name.strip(),
        "email": str(data.email),
    }

    if not data.name.strip():
        existing_name = (user.display_name or "").strip()
        if existing_name:
            raise HTTPException(status_code=422, detail="Name is required.")

    if role == "student":
        if not data.student_id or not data.grade_level or not data.section or not data.sex:
            raise HTTPException(
                status_code=422,
                detail="Student requires student ID, grade level, section, and sex.",
            )
        check_duplicate_user_id(session, role, data.student_id, uid)
        claims["student_id"] = data.student_id
        profile_updates.update(
            {
                "student_id": data.student_id,
                "grade_level": data.grade_level,
                "section": data.section,
                "sex": data.sex,
            }
        )
    elif role == "teacher":
        if not data.employee_id or not data.department_subject:
            raise HTTPException(
                status_code=422,
                detail="Teacher requires employee ID and department/subject.",
            )
        check_duplicate_user_id(session, role, data.employee_id, uid)
        claims["employee_id"] = data.employee_id
        profile_updates.update(
            {
                "employee_id": data.employee_id,
                "department_subject": data.department_subject,
            }
        )
    else:
        profile_updates["status"] = "inactive" if data.disabled else "active"

    try:
        if data.disabled is not None:
            user_updates["disabled"] = data.disabled
        updated_user = firebase_auth.update_user(uid, **user_updates)
    except firebase_auth.EmailAlreadyExistsError:
        raise HTTPException(
            status_code=409,
            detail="An account with this email already exists.",
        ) from None

    claims["role"] = role
    firebase_auth.set_custom_user_claims(uid, claims)

    profile = session.get(User, uid)
    if profile is None:
        profile = User(uid=uid, role=role, created_at=datetime.now(timezone.utc))
    for field, value in profile_updates.items():
        setattr(profile, field, value)
    profile.updated_at = datetime.now(timezone.utc)
    session.add(profile)
    session.commit()

    return {"message": "User updated successfully", "uid": updated_user.uid}


@router.patch("/admin/users/{uid}/status")
def update_user_status(
    uid: str,
    data: UserStatusRequest,
    decoded_token: dict[str, Any] = Depends(require_admin),
    session: Session = Depends(get_session),
) -> dict[str, Any]:
    user, claims = ensure_editable_user(uid)
    if uid == decoded_token["uid"] and data.disabled:
        raise HTTPException(
            status_code=403,
            detail="You can't deactivate your own account.",
        )
    if (
        claims.get("role") == "admin"
        and data.disabled
        and active_admin_count(session) <= 1
    ):
        raise HTTPException(
            status_code=409,
            detail="At least one active admin is required.",
        )
    try:
        user = firebase_auth.update_user(uid, disabled=data.disabled)
    except firebase_auth.UserNotFoundError:
        raise HTTPException(status_code=404, detail="User account not found.") from None

    profile = session.get(User, uid)
    if profile is not None:
        profile.status = "disabled" if data.disabled else "active"
        profile.updated_at = datetime.now(timezone.utc)
        session.add(profile)
        session.commit()

    return {
        "message": "User status updated successfully",
        "uid": user.uid,
        "disabled": user.disabled,
    }


def check_duplicate_id(session: Session, data: CreateUserRequest) -> None:
    if data.role == "student" and data.student_id:
        existing = session.exec(
            select(User).where(User.student_id == data.student_id)
        ).first()
        if existing is not None:
            raise HTTPException(
                status_code=409,
                detail="A student with this Student ID already exists.",
            )

    if data.role == "teacher" and data.employee_id:
        existing = session.exec(
            select(User).where(User.employee_id == data.employee_id)
        ).first()
        if existing is not None:
            raise HTTPException(
                status_code=409,
                detail="A teacher with this Employee ID already exists.",
            )


@router.post("/admin/users")
def create_user(
    data: CreateUserRequest,
    decoded_token: dict[str, Any] = Depends(require_admin),
    session: Session = Depends(get_session),
) -> dict[str, Any]:

    name = data.name.strip()
    if len(name) < 2 or len(name) > 100:
        raise HTTPException(
            status_code=422,
            detail="Full name must be between 2 and 100 characters.",
        )

    check_duplicate_id(session, data)

    if data.role == "student":
        if (
            not data.student_id
            or not data.grade_level
            or not data.section
            or not data.sex
        ):
            raise HTTPException(
                status_code=422,
                detail="Student requires student ID, grade level, section, and sex.",
            )

    if data.role == "teacher":
        if not data.employee_id or not data.department_subject:
            raise HTTPException(
                status_code=422,
                detail="Teacher requires employee ID and department/subject.",
            )

    try:
        user = firebase_auth.create_user(
            email=data.email,
            display_name=name,
            password=secrets.token_urlsafe(24),
        )
    except firebase_auth.EmailAlreadyExistsError:
        raise HTTPException(
            status_code=409,
            detail="An account with this email already exists.",
        ) from None

    except Exception:
        raise HTTPException(
            status_code=400,
            detail="Unable to create the user account.",
        ) from None

    claims = {
        "role": data.role,
    }

    if data.role == "student":
        claims["student_id"] = data.student_id

    if data.role == "teacher":
        claims["employee_id"] = data.employee_id

    firebase_auth.set_custom_user_claims(
        user.uid,
        claims,
    )

    profile = User(
        uid=user.uid,
        name=data.name,
        email=data.email,
        role=data.role,
        status="active",
        created_at=datetime.now(timezone.utc),
    )

    if data.role == "student":
        profile.grade_level = data.grade_level
        profile.section = data.section
        profile.sex = data.sex
        profile.student_id = data.student_id

    if data.role == "teacher":
        profile.employee_id = data.employee_id
        profile.department_subject = data.department_subject

    session.add(profile)
    session.commit()

    return {
        "message": "User created successfully",
        "uid": user.uid,
        "email": user.email,
        "role": data.role,
    }
