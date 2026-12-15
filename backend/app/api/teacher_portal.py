"""Teacher-only pages: attendance and faculty profile."""

from datetime import date
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from sqlmodel import Session

from app.api.auth import verify_firebase_token
from app.db.models import User
from app.db.session import get_session
from app.models.attendance import (
    AttendanceDayResponse,
    AttendanceSaveRequest,
    AttendanceSummaryResponse,
)
from app.services import attendance_service, grading_service
from app.services.lesson_access_service import validate_active_account

router = APIRouter()


def require_teacher(decoded_token: dict[str, Any], session: Session) -> str:
    if decoded_token.get("role") != "teacher":
        raise HTTPException(status_code=403, detail="Insufficient permissions.")
    uid = decoded_token.get("uid")
    if not isinstance(uid, str) or not uid:
        raise HTTPException(status_code=401, detail="Invalid Firebase ID token.")
    validate_active_account(session, uid, "teacher")
    return uid


@router.get("/teacher/attendance", response_model=AttendanceDayResponse)
def read_attendance_day(
    class_id: str,
    subject_id: str,
    attendance_date: date,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> AttendanceDayResponse:
    teacher_uid = require_teacher(decoded_token, session)
    return attendance_service.get_attendance_day(
        session, teacher_uid, class_id, subject_id, attendance_date
    )


@router.put("/teacher/attendance", response_model=AttendanceDayResponse)
def save_attendance_day(
    request: AttendanceSaveRequest,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> AttendanceDayResponse:
    teacher_uid = require_teacher(decoded_token, session)
    return attendance_service.save_attendance_day(session, teacher_uid, request)


@router.get("/teacher/attendance/summary", response_model=AttendanceSummaryResponse)
def read_attendance_summary(
    class_id: str,
    subject_id: str,
    date_from: date,
    date_to: date,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> AttendanceSummaryResponse:
    teacher_uid = require_teacher(decoded_token, session)
    return attendance_service.get_attendance_summary(
        session, teacher_uid, class_id, subject_id, date_from, date_to
    )


@router.get("/teacher/profile")
def read_faculty_profile(
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> dict[str, Any]:
    teacher_uid = require_teacher(decoded_token, session)
    profile = session.get(User, teacher_uid)
    return {
        "uid": profile.uid,
        "name": profile.name or profile.display_name,
        "email": profile.email or decoded_token.get("email"),
        "employee_id": profile.employee_id,
        "department_subject": profile.department_subject,
        "status": profile.status,
        "created_at": profile.created_at,
        # Lets the Password page explain Google-only accounts.
        "sign_in_provider": (decoded_token.get("firebase") or {}).get("sign_in_provider"),
    }


# ---------------------------------------------------------------------------
# Grade Setup, Grading Sheet, Reports (compliance)
# ---------------------------------------------------------------------------
@router.get("/teacher/grading/setup", response_model=grading_service.GradeSetupResponse)
def read_grade_setup(
    class_id: str,
    subject_id: str,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> grading_service.GradeSetupResponse:
    teacher_uid = require_teacher(decoded_token, session)
    return grading_service.get_setup(session, teacher_uid, class_id, subject_id)


@router.put("/teacher/grading/setup", response_model=grading_service.GradeSetupResponse)
def save_grade_setup(
    request: grading_service.GradeSetupSaveRequest,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> grading_service.GradeSetupResponse:
    teacher_uid = require_teacher(decoded_token, session)
    return grading_service.save_setup(session, teacher_uid, request)


@router.get("/teacher/grading/sheet", response_model=grading_service.GradingSheetResponse)
def read_grading_sheet(
    class_id: str,
    subject_id: str,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> grading_service.GradingSheetResponse:
    teacher_uid = require_teacher(decoded_token, session)
    return grading_service.grading_sheet(session, teacher_uid, class_id, subject_id)


@router.get("/teacher/reports/compliance", response_model=grading_service.ComplianceResponse)
def read_compliance_report(
    class_id: str,
    subject_id: str,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> grading_service.ComplianceResponse:
    teacher_uid = require_teacher(decoded_token, session)
    return grading_service.compliance_report(session, teacher_uid, class_id, subject_id)
