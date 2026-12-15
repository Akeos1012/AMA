"""Activities with file submissions (#32, #34)."""

from typing import Any

from fastapi import APIRouter, Depends, File, Form, HTTPException, Response, UploadFile, status
from fastapi.responses import FileResponse
from sqlmodel import Session

from app.api.auth import verify_firebase_token
from app.db.session import get_session
from app.models.activity import (
    ActivityCreateRequest,
    ActivityResponse,
    ActivityUpdateRequest,
    GradeRequest,
    StudentActivityResponse,
    SubmissionRosterResponse,
    SubmissionRosterRow,
)
from app.services import activity_service, file_storage
from app.services.lesson_access_service import validate_active_account

router = APIRouter()


def _account(decoded_token: dict[str, Any], session: Session, role: str) -> str:
    if decoded_token.get("role") != role:
        raise HTTPException(status_code=403, detail="Insufficient permissions.")
    uid = decoded_token.get("uid")
    if not isinstance(uid, str) or not uid:
        raise HTTPException(status_code=401, detail="Invalid Firebase ID token.")
    validate_active_account(session, uid, role)
    return uid


# ---- teacher ---------------------------------------------------------------
@router.post("/activities", response_model=ActivityResponse, status_code=status.HTTP_201_CREATED)
def create_activity(
    data: ActivityCreateRequest,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> ActivityResponse:
    return activity_service.create_activity(session, _account(decoded_token, session, "teacher"), data)


@router.get("/activities", response_model=list[ActivityResponse])
def list_activities(
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> list[ActivityResponse]:
    return activity_service.list_teacher_activities(session, _account(decoded_token, session, "teacher"))


@router.patch("/activities/{activity_id}", response_model=ActivityResponse)
def update_activity(
    activity_id: str,
    data: ActivityUpdateRequest,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> ActivityResponse:
    teacher_uid = _account(decoded_token, session, "teacher")
    return activity_service.update_activity(session, teacher_uid, activity_id, data)


@router.post("/activities/{activity_id}/publish", response_model=ActivityResponse)
def publish_activity(
    activity_id: str,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> ActivityResponse:
    teacher_uid = _account(decoded_token, session, "teacher")
    return activity_service.set_activity_status(session, teacher_uid, activity_id, True)


@router.post("/activities/{activity_id}/unpublish", response_model=ActivityResponse)
def unpublish_activity(
    activity_id: str,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> ActivityResponse:
    teacher_uid = _account(decoded_token, session, "teacher")
    return activity_service.set_activity_status(session, teacher_uid, activity_id, False)


@router.delete("/activities/{activity_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_activity(
    activity_id: str,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> Response:
    activity_service.delete_activity(session, _account(decoded_token, session, "teacher"), activity_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/activities/{activity_id}/files", response_model=ActivityResponse)
async def upload_attachments(
    activity_id: str,
    files: list[UploadFile] = File(...),
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> ActivityResponse:
    teacher_uid = _account(decoded_token, session, "teacher")
    return await activity_service.add_attachments(session, teacher_uid, activity_id, files)


@router.delete("/activities/{activity_id}/files/{file_id}", response_model=ActivityResponse)
def delete_attachment(
    activity_id: str,
    file_id: str,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> ActivityResponse:
    teacher_uid = _account(decoded_token, session, "teacher")
    return activity_service.delete_attachment(session, teacher_uid, activity_id, file_id)


@router.get("/activities/{activity_id}/submissions", response_model=SubmissionRosterResponse)
def list_submissions(
    activity_id: str,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> SubmissionRosterResponse:
    teacher_uid = _account(decoded_token, session, "teacher")
    return activity_service.submission_roster(session, teacher_uid, activity_id)


@router.put(
    "/activities/{activity_id}/submissions/{student_uid}/grade",
    response_model=SubmissionRosterRow,
)
def grade_submission(
    activity_id: str,
    student_uid: str,
    data: GradeRequest,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> SubmissionRosterRow:
    teacher_uid = _account(decoded_token, session, "teacher")
    return activity_service.grade_submission(session, teacher_uid, activity_id, student_uid, data)


# ---- student ---------------------------------------------------------------
@router.get("/student/activities", response_model=list[StudentActivityResponse])
def list_student_activities(
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> list[StudentActivityResponse]:
    return activity_service.list_student_activities(session, _account(decoded_token, session, "student"))


@router.get("/student/activities/{activity_id}", response_model=StudentActivityResponse)
def read_student_activity(
    activity_id: str,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> StudentActivityResponse:
    student_uid = _account(decoded_token, session, "student")
    return activity_service.get_student_activity(session, student_uid, activity_id)


@router.post("/student/activities/{activity_id}/submission", response_model=StudentActivityResponse)
async def submit_activity(
    activity_id: str,
    text_response: str | None = Form(default=None),
    files: list[UploadFile] = File(default=[]),
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> StudentActivityResponse:
    student_uid = _account(decoded_token, session, "student")
    return await activity_service.submit_activity(
        session, student_uid, activity_id, text_response, files
    )


@router.delete(
    "/student/activities/{activity_id}/submission/files/{file_id}",
    response_model=StudentActivityResponse,
)
def delete_submission_file(
    activity_id: str,
    file_id: str,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> StudentActivityResponse:
    student_uid = _account(decoded_token, session, "student")
    return activity_service.delete_submission_file(session, student_uid, activity_id, file_id)


# ---- downloads -------------------------------------------------------------
@router.get("/files/{file_id}")
def download_file(
    file_id: str,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> FileResponse:
    role = decoded_token.get("role")
    if role not in {"teacher", "student"}:
        raise HTTPException(status_code=403, detail="Insufficient permissions.")
    uid = _account(decoded_token, session, role)
    record = activity_service.authorize_download(session, uid, role, file_id)
    return FileResponse(
        file_storage.stored_path(record.storage_key),
        media_type=record.content_type,
        filename=record.original_name,
        content_disposition_type="attachment",
        headers={"X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store"},
    )
