import asyncio
import json
import logging
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, WebSocket, WebSocketDisconnect, status
from google.cloud.firestore_v1 import FieldFilter

from app.api.auth import verify_firebase_token
from app.api.lessons import require_role
from app.models.student_quiz import (
    StudentQuizAttemptSaveRequest,
    StudentQuizAttemptSaveResponse,
    StudentQuizListResponse,
    StudentQuizResponse,
    StudentQuizSubmissionRequest,
    StudentQuizSubmissionResponse,
)
from app.models.quiz_results import (
    QuizEssayGradeRequest,
    QuizResultsResponse,
    QuizStudentResultDetail,
    StudentQuizResultsResponse,
)
from app.models.generation import QuizResultVisibilityUpdateRequest
from app.models.realtime_quiz import (
    RealtimeAnswerRequest,
    RealtimeAnswerResponse,
    RealtimeJoinRequest,
    RealtimeSessionResponse,
    RealtimeSessionResultsResponse,
    RealtimeSessionHistoryItem,
)
from app.services.lesson_access_service import validate_active_account
from app.services.quiz_results_service import (
    get_student_quiz_results,
    get_student_quiz_result,
    grade_student_quiz_essays,
    list_quiz_results,
    update_quiz_result_visibility,
)
from app.services.student_quiz_service import (
    get_student_quiz,
    list_student_quizzes,
    save_student_quiz_attempt,
    submit_student_quiz,
)
from app.services.realtime_quiz_service import (
    advance_realtime_session,
    close_realtime_session,
    create_realtime_session,
    get_realtime_session,
    get_recoverable_realtime_session,
    get_realtime_session_results,
    list_realtime_session_history,
    join_realtime_session,
    pause_realtime_session,
    start_realtime_session,
    submit_realtime_answer,
    _participant_reference,
    _session_reference,
)
from firebase_admin import auth as firebase_auth, firestore


router = APIRouter()
logger = logging.getLogger("app.api.quizzes")


def get_database():
    return firestore.client()


@router.get("/quizzes/{quiz_id}/realtime-sessions", response_model=list[RealtimeSessionHistoryItem])
def read_realtime_session_history(
    quiz_id: str,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
) -> list[RealtimeSessionHistoryItem]:
    teacher_uid = require_role(decoded_token, "teacher")
    database = get_database()
    validate_active_account(database, teacher_uid, "teacher")
    return list_realtime_session_history(database, quiz_id, teacher_uid)


@router.get("/student/quizzes", response_model=list[StudentQuizListResponse])
def read_student_quizzes(
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
) -> list[StudentQuizListResponse]:
    student_uid = require_role(decoded_token, "student")
    database = get_database()
    validate_active_account(database, student_uid, "student")
    return list_student_quizzes(database, student_uid)


@router.get("/student/quizzes/{quiz_id}", response_model=StudentQuizResponse)
def read_student_quiz(
    quiz_id: str,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
) -> StudentQuizResponse:
    student_uid = require_role(decoded_token, "student")
    database = get_database()
    validate_active_account(database, student_uid, "student")
    return get_student_quiz(database, quiz_id, student_uid)


@router.put(
    "/student/quizzes/{quiz_id}/attempts/{attempt_id}",
    response_model=StudentQuizAttemptSaveResponse,
)
def save_student_quiz_answers(
    quiz_id: str,
    attempt_id: str,
    body: StudentQuizAttemptSaveRequest,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
) -> StudentQuizAttemptSaveResponse:
    student_uid = require_role(decoded_token, "student")
    database = get_database()
    validate_active_account(database, student_uid, "student")
    return save_student_quiz_attempt(
        database, quiz_id, student_uid, attempt_id, body
    )


@router.post(
    "/student/quizzes/{quiz_id}/submit",
    response_model=StudentQuizSubmissionResponse,
)
def submit_quiz_answers(
    quiz_id: str,
    body: StudentQuizSubmissionRequest,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
) -> StudentQuizSubmissionResponse:
    student_uid = require_role(decoded_token, "student")
    database = get_database()
    validate_active_account(database, student_uid, "student")
    return submit_student_quiz(database, quiz_id, student_uid, body)


@router.get(
    "/student/quizzes/{quiz_id}/results",
    response_model=StudentQuizResultsResponse,
)
def read_student_quiz_results(
    quiz_id: str,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
) -> StudentQuizResultsResponse:
    student_uid = require_role(decoded_token, "student")
    database = get_database()
    validate_active_account(database, student_uid, "student")
    return get_student_quiz_results(database, quiz_id, student_uid)


@router.get(
    "/quizzes/{quiz_id}/results",
    response_model=QuizResultsResponse,
)
def read_quiz_results(
    quiz_id: str,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
) -> QuizResultsResponse:
    teacher_uid = require_role(decoded_token, "teacher")
    database = get_database()
    validate_active_account(database, teacher_uid, "teacher")
    return list_quiz_results(database, quiz_id, teacher_uid)


@router.get(
    "/quizzes/{quiz_id}/results/{student_uid}",
    response_model=QuizStudentResultDetail,
)
def read_student_quiz_result(
    quiz_id: str,
    student_uid: str,
    attempt_id: str | None = None,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
) -> QuizStudentResultDetail:
    teacher_uid = require_role(decoded_token, "teacher")
    database = get_database()
    validate_active_account(database, teacher_uid, "teacher")
    return get_student_quiz_result(
        database,
        quiz_id,
        student_uid,
        teacher_uid,
        attempt_id=attempt_id,
    )


@router.put(
    "/quizzes/{quiz_id}/results/visibility",
    response_model=QuizResultVisibilityUpdateRequest,
)
def set_quiz_result_visibility(
    quiz_id: str,
    body: QuizResultVisibilityUpdateRequest,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
) -> QuizResultVisibilityUpdateRequest:
    teacher_uid = require_role(decoded_token, "teacher")
    database = get_database()
    validate_active_account(database, teacher_uid, "teacher")
    return update_quiz_result_visibility(database, quiz_id, teacher_uid, body)


@router.post(
    "/quizzes/{quiz_id}/realtime-sessions",
    response_model=RealtimeSessionResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_quiz_realtime_session(
    quiz_id: str,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
) -> RealtimeSessionResponse:
    teacher_uid = require_role(decoded_token, "teacher")
    database = get_database()
    validate_active_account(database, teacher_uid, "teacher")
    return create_realtime_session(database, quiz_id, teacher_uid)


@router.get(
    "/quizzes/{quiz_id}/realtime-sessions/current",
    response_model=RealtimeSessionResponse,
)
def read_current_quiz_realtime_session(
    quiz_id: str,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
) -> RealtimeSessionResponse:
    teacher_uid = require_role(decoded_token, "teacher")
    database = get_database()
    validate_active_account(database, teacher_uid, "teacher")
    return get_recoverable_realtime_session(database, quiz_id, teacher_uid)


@router.post(
    "/realtime/sessions/join",
    response_model=RealtimeSessionResponse,
)
def join_quiz_realtime_session(
    body: RealtimeJoinRequest,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
) -> RealtimeSessionResponse:
    student_uid = require_role(decoded_token, "student")
    database = get_database()
    validate_active_account(database, student_uid, "student")
    return join_realtime_session(database, body.room_code, student_uid)


@router.get(
    "/realtime/sessions/{session_id}",
    response_model=RealtimeSessionResponse,
)
def read_realtime_session(
    session_id: str,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
) -> RealtimeSessionResponse:
    database = get_database()
    uid = decoded_token.get("uid")
    role = decoded_token.get("role")
    if role == "teacher":
        teacher_uid = require_role(decoded_token, "teacher")
        validate_active_account(database, teacher_uid, "teacher")
        return get_realtime_session(database, session_id, teacher_uid=teacher_uid)
    student_uid = require_role(decoded_token, "student")
    validate_active_account(database, student_uid, "student")
    return get_realtime_session(database, session_id, student_uid=student_uid)


@router.post(
    "/realtime/sessions/{session_id}/start",
    response_model=RealtimeSessionResponse,
)
def start_quiz_realtime_session(
    session_id: str,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
) -> RealtimeSessionResponse:
    teacher_uid = require_role(decoded_token, "teacher")
    database = get_database()
    validate_active_account(database, teacher_uid, "teacher")
    return start_realtime_session(database, session_id, teacher_uid)


@router.post(
    "/realtime/sessions/{session_id}/answer",
    response_model=RealtimeAnswerResponse,
)
def submit_quiz_realtime_answer(
    session_id: str,
    body: RealtimeAnswerRequest,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
) -> RealtimeAnswerResponse:
    student_uid = require_role(decoded_token, "student")
    database = get_database()
    validate_active_account(database, student_uid, "student")
    return submit_realtime_answer(database, session_id, student_uid, body)


@router.post(
    "/realtime/sessions/{session_id}/advance",
    response_model=RealtimeSessionResponse,
)
def advance_quiz_realtime_session(
    session_id: str,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
) -> RealtimeSessionResponse:
    teacher_uid = require_role(decoded_token, "teacher")
    database = get_database()
    validate_active_account(database, teacher_uid, "teacher")
    return advance_realtime_session(database, session_id, teacher_uid)


@router.post(
    "/realtime/sessions/{session_id}/pause",
    response_model=RealtimeSessionResponse,
)
def pause_quiz_realtime_session(
    session_id: str,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
) -> RealtimeSessionResponse:
    teacher_uid = require_role(decoded_token, "teacher")
    database = get_database()
    validate_active_account(database, teacher_uid, "teacher")
    return pause_realtime_session(database, session_id, teacher_uid)


@router.post(
    "/realtime/sessions/{session_id}/resume",
    response_model=RealtimeSessionResponse,
)
def resume_quiz_realtime_session(
    session_id: str,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
) -> RealtimeSessionResponse:
    teacher_uid = require_role(decoded_token, "teacher")
    database = get_database()
    validate_active_account(database, teacher_uid, "teacher")
    return pause_realtime_session(database, session_id, teacher_uid, resume=True)


@router.post(
    "/realtime/sessions/{session_id}/close",
    response_model=RealtimeSessionResponse,
)
def close_quiz_realtime_session(
    session_id: str,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
) -> RealtimeSessionResponse:
    teacher_uid = require_role(decoded_token, "teacher")
    database = get_database()
    validate_active_account(database, teacher_uid, "teacher")
    return close_realtime_session(database, session_id, teacher_uid)


@router.get(
    "/realtime/sessions/{session_id}/results",
    response_model=RealtimeSessionResultsResponse,
)
def read_quiz_realtime_results(
    session_id: str,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
) -> RealtimeSessionResultsResponse:
    database = get_database()
    if decoded_token.get("role") == "teacher":
        teacher_uid = require_role(decoded_token, "teacher")
        validate_active_account(database, teacher_uid, "teacher")
        return get_realtime_session_results(
            database, session_id, teacher_uid=teacher_uid
        )
    student_uid = require_role(decoded_token, "student")
    validate_active_account(database, student_uid, "student")
    return get_realtime_session_results(
        database, session_id, student_uid=student_uid
    )


@router.websocket("/realtime/sessions/{session_id}/ws")
async def realtime_session_websocket(websocket: WebSocket, session_id: str):
    await websocket.accept()
    database = get_database()
    try:
        auth_message = await asyncio.wait_for(websocket.receive_json(), timeout=10)
        token = auth_message.get("token") if isinstance(auth_message, dict) else None
        if not isinstance(token, str) or not token:
            await websocket.close(code=1008, reason="Authentication required.")
            return
        decoded_token = firebase_auth.verify_id_token(token, check_revoked=True)
        uid = decoded_token.get("uid")
        role = decoded_token.get("role")
        if not isinstance(uid, str) or role not in {"teacher", "student"}:
            await websocket.close(code=1008, reason="Authentication required.")
            return
        validate_active_account(database, uid, role)
        if role == "teacher":
            initial = get_realtime_session(database, session_id, teacher_uid=uid)
            teacher_view = True
        else:
            initial = get_realtime_session(database, session_id, student_uid=uid)
            teacher_view = False

        await websocket.send_json({"type": "state", "data": initial.model_dump(mode="json")})
        loop = asyncio.get_running_loop()
        updates: asyncio.Queue[None] = asyncio.Queue()
        watches = []
        stopped = False
        cleanup_complete = False

        def cleanup_watches():
            nonlocal stopped, cleanup_complete
            stopped = True
            if cleanup_complete:
                return
            cleanup_complete = True
            for watch in watches:
                try:
                    watch.unsubscribe()
                except Exception:
                    logger.exception("Realtime websocket listener cleanup failed.")

        def notify_update(*_args):
            if stopped:
                return
            try:
                loop.call_soon_threadsafe(updates.put_nowait, None)
            except RuntimeError:
                logger.debug("Realtime websocket update ignored after disconnect.")

        session_ref = _session_reference(database, session_id)
        participant_query = database.collection("realtime_quiz_participants").where(
            filter=FieldFilter("session_id", "==", session_id)
        )
        response_query = database.collection("realtime_quiz_responses").where(
            filter=FieldFilter("session_id", "==", session_id)
        )
        try:
            watches.append(session_ref.on_snapshot(notify_update))
            watches.append(participant_query.on_snapshot(notify_update))
            watches.append(response_query.on_snapshot(notify_update))
            while True:
                try:
                    await asyncio.wait_for(updates.get(), timeout=20)
                except asyncio.TimeoutError:
                    if stopped:
                        break
                    await websocket.send_json({"type": "heartbeat"})
                    continue
                if stopped:
                    break
                if role == "teacher":
                    state = get_realtime_session(
                        database,
                        session_id,
                        teacher_uid=uid,
                    )
                else:
                    state = get_realtime_session(
                        database,
                        session_id,
                        student_uid=uid,
                    )
                await websocket.send_json(
                    {"type": "state", "data": state.model_dump(mode="json")}
                )
                if state.status in {"completed", "closed"}:
                    stopped = True
                    await websocket.close(code=4000, reason="Realtime session ended.")
                    break
        finally:
            cleanup_watches()
    except WebSocketDisconnect:
        return
    except asyncio.TimeoutError:
        await websocket.close(code=1008, reason="Authentication timed out.")
    except (
        firebase_auth.ExpiredIdTokenError,
        firebase_auth.RevokedIdTokenError,
        firebase_auth.UserDisabledError,
        firebase_auth.InvalidIdTokenError,
        ValueError,
        KeyError,
        HTTPException,
    ):
        await websocket.close(code=1008, reason="Realtime session access denied.")
    except Exception:
        logger.exception("Realtime websocket failed (session_id=%s).", session_id)
        await websocket.close(
            code=1011,
            reason="Realtime connection failed.",
        )


@router.put(
    "/quizzes/{quiz_id}/results/{student_uid}/grade",
    response_model=QuizStudentResultDetail,
)
def grade_student_quiz_result(
    quiz_id: str,
    student_uid: str,
    body: QuizEssayGradeRequest,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
) -> QuizStudentResultDetail:
    teacher_uid = require_role(decoded_token, "teacher")
    database = get_database()
    validate_active_account(database, teacher_uid, "teacher")
    return grade_student_quiz_essays(
        database, quiz_id, student_uid, teacher_uid, body
    )
