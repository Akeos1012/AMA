import logging
from typing import Any

from fastapi import APIRouter, Depends, status

from app.api.auth import verify_firebase_token
from app.api.lessons import get_quiz_orchestrator, require_role
from app.models.student_quiz import (
    StudentQuizAttemptSaveRequest,
    StudentQuizAttemptSaveResponse,
    StudentQuizListResponse,
    StudentQuizResponse,
    LessonPracticeStartResponse,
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
from app.services.lesson_quiz_service import create_lesson_practice_quiz
from app.services.quiz_generation_orchestrator import QuizGenerationOrchestrator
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
)
from sqlmodel import Session

from app.db.session import get_session


router = APIRouter()
logger = logging.getLogger("app.api.quizzes")


@router.get("/quizzes/{quiz_id}/realtime-sessions", response_model=list[RealtimeSessionHistoryItem])
def read_realtime_session_history(
    quiz_id: str,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> list[RealtimeSessionHistoryItem]:
    teacher_uid = require_role(decoded_token, "teacher")
    validate_active_account(session, teacher_uid, "teacher")
    return list_realtime_session_history(session, quiz_id, teacher_uid)


@router.get("/student/quizzes", response_model=list[StudentQuizListResponse])
def read_student_quizzes(
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> list[StudentQuizListResponse]:
    student_uid = require_role(decoded_token, "student")
    validate_active_account(session, student_uid, "student")
    return list_student_quizzes(session, student_uid)


@router.post(
    "/student/lessons/{lesson_id}/practice",
    response_model=LessonPracticeStartResponse,
)
def create_student_lesson_practice(
    lesson_id: str,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    orchestrator: QuizGenerationOrchestrator = Depends(get_quiz_orchestrator),
    session: Session = Depends(get_session),
) -> LessonPracticeStartResponse:
    student_uid = require_role(decoded_token, "student")
    validate_active_account(session, student_uid, "student")
    quiz = create_lesson_practice_quiz(
        session, lesson_id, student_uid, orchestrator
    )
    return LessonPracticeStartResponse(
        quiz_id=quiz.id,
        version=quiz.formative_version,
    )


@router.get("/student/quizzes/{quiz_id}", response_model=StudentQuizResponse)
def read_student_quiz(
    quiz_id: str,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> StudentQuizResponse:
    student_uid = require_role(decoded_token, "student")
    validate_active_account(session, student_uid, "student")
    return get_student_quiz(session, quiz_id, student_uid)


@router.put(
    "/student/quizzes/{quiz_id}/attempts/{attempt_id}",
    response_model=StudentQuizAttemptSaveResponse,
)
def save_student_quiz_answers(
    quiz_id: str,
    attempt_id: str,
    body: StudentQuizAttemptSaveRequest,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> StudentQuizAttemptSaveResponse:
    student_uid = require_role(decoded_token, "student")
    validate_active_account(session, student_uid, "student")
    return save_student_quiz_attempt(
        session, quiz_id, student_uid, attempt_id, body
    )


@router.post(
    "/student/quizzes/{quiz_id}/submit",
    response_model=StudentQuizSubmissionResponse,
)
def submit_quiz_answers(
    quiz_id: str,
    body: StudentQuizSubmissionRequest,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> StudentQuizSubmissionResponse:
    student_uid = require_role(decoded_token, "student")
    validate_active_account(session, student_uid, "student")
    return submit_student_quiz(session, quiz_id, student_uid, body)


@router.get(
    "/student/quizzes/{quiz_id}/results",
    response_model=StudentQuizResultsResponse,
)
def read_student_quiz_results(
    quiz_id: str,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> StudentQuizResultsResponse:
    student_uid = require_role(decoded_token, "student")
    validate_active_account(session, student_uid, "student")
    return get_student_quiz_results(session, quiz_id, student_uid)


@router.get(
    "/quizzes/{quiz_id}/results",
    response_model=QuizResultsResponse,
)
def read_quiz_results(
    quiz_id: str,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> QuizResultsResponse:
    teacher_uid = require_role(decoded_token, "teacher")
    validate_active_account(session, teacher_uid, "teacher")
    return list_quiz_results(session, quiz_id, teacher_uid)


@router.get(
    "/quizzes/{quiz_id}/results/{student_uid}",
    response_model=QuizStudentResultDetail,
)
def read_student_quiz_result(
    quiz_id: str,
    student_uid: str,
    attempt_id: str | None = None,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> QuizStudentResultDetail:
    teacher_uid = require_role(decoded_token, "teacher")
    validate_active_account(session, teacher_uid, "teacher")
    return get_student_quiz_result(
        session,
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
    session: Session = Depends(get_session),
) -> QuizResultVisibilityUpdateRequest:
    teacher_uid = require_role(decoded_token, "teacher")
    validate_active_account(session, teacher_uid, "teacher")
    return update_quiz_result_visibility(session, quiz_id, teacher_uid, body)


@router.post(
    "/quizzes/{quiz_id}/realtime-sessions",
    response_model=RealtimeSessionResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_quiz_realtime_session(
    quiz_id: str,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> RealtimeSessionResponse:
    teacher_uid = require_role(decoded_token, "teacher")
    validate_active_account(session, teacher_uid, "teacher")
    return create_realtime_session(session, quiz_id, teacher_uid)


@router.get(
    "/quizzes/{quiz_id}/realtime-sessions/current",
    response_model=RealtimeSessionResponse,
)
def read_current_quiz_realtime_session(
    quiz_id: str,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> RealtimeSessionResponse:
    teacher_uid = require_role(decoded_token, "teacher")
    validate_active_account(session, teacher_uid, "teacher")
    return get_recoverable_realtime_session(session, quiz_id, teacher_uid)


@router.post(
    "/realtime/sessions/join",
    response_model=RealtimeSessionResponse,
)
def join_quiz_realtime_session(
    body: RealtimeJoinRequest,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> RealtimeSessionResponse:
    student_uid = require_role(decoded_token, "student")
    validate_active_account(session, student_uid, "student")
    return join_realtime_session(session, body.room_code, student_uid)


@router.get(
    "/realtime/sessions/{session_id}",
    response_model=RealtimeSessionResponse,
)
def read_realtime_session(
    session_id: str,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> RealtimeSessionResponse:
    role = decoded_token.get("role")
    if role == "teacher":
        teacher_uid = require_role(decoded_token, "teacher")
        validate_active_account(session, teacher_uid, "teacher")
        return get_realtime_session(session, session_id, teacher_uid=teacher_uid)
    student_uid = require_role(decoded_token, "student")
    validate_active_account(session, student_uid, "student")
    return get_realtime_session(session, session_id, student_uid=student_uid)


@router.post(
    "/realtime/sessions/{session_id}/start",
    response_model=RealtimeSessionResponse,
)
def start_quiz_realtime_session(
    session_id: str,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> RealtimeSessionResponse:
    teacher_uid = require_role(decoded_token, "teacher")
    validate_active_account(session, teacher_uid, "teacher")
    return start_realtime_session(session, session_id, teacher_uid)


@router.post(
    "/realtime/sessions/{session_id}/answer",
    response_model=RealtimeAnswerResponse,
)
def submit_quiz_realtime_answer(
    session_id: str,
    body: RealtimeAnswerRequest,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> RealtimeAnswerResponse:
    student_uid = require_role(decoded_token, "student")
    validate_active_account(session, student_uid, "student")
    return submit_realtime_answer(session, session_id, student_uid, body)


@router.post(
    "/realtime/sessions/{session_id}/advance",
    response_model=RealtimeSessionResponse,
)
def advance_quiz_realtime_session(
    session_id: str,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> RealtimeSessionResponse:
    teacher_uid = require_role(decoded_token, "teacher")
    validate_active_account(session, teacher_uid, "teacher")
    return advance_realtime_session(session, session_id, teacher_uid)


@router.post(
    "/realtime/sessions/{session_id}/pause",
    response_model=RealtimeSessionResponse,
)
def pause_quiz_realtime_session(
    session_id: str,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> RealtimeSessionResponse:
    teacher_uid = require_role(decoded_token, "teacher")
    validate_active_account(session, teacher_uid, "teacher")
    return pause_realtime_session(session, session_id, teacher_uid)


@router.post(
    "/realtime/sessions/{session_id}/resume",
    response_model=RealtimeSessionResponse,
)
def resume_quiz_realtime_session(
    session_id: str,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> RealtimeSessionResponse:
    teacher_uid = require_role(decoded_token, "teacher")
    validate_active_account(session, teacher_uid, "teacher")
    return pause_realtime_session(session, session_id, teacher_uid, resume=True)


@router.post(
    "/realtime/sessions/{session_id}/close",
    response_model=RealtimeSessionResponse,
)
def close_quiz_realtime_session(
    session_id: str,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> RealtimeSessionResponse:
    teacher_uid = require_role(decoded_token, "teacher")
    validate_active_account(session, teacher_uid, "teacher")
    return close_realtime_session(session, session_id, teacher_uid)


@router.get(
    "/realtime/sessions/{session_id}/results",
    response_model=RealtimeSessionResultsResponse,
)
def read_quiz_realtime_results(
    session_id: str,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> RealtimeSessionResultsResponse:
    if decoded_token.get("role") == "teacher":
        teacher_uid = require_role(decoded_token, "teacher")
        validate_active_account(session, teacher_uid, "teacher")
        return get_realtime_session_results(
            session, session_id, teacher_uid=teacher_uid
        )
    student_uid = require_role(decoded_token, "student")
    validate_active_account(session, student_uid, "student")
    return get_realtime_session_results(
        session, session_id, student_uid=student_uid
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
    session: Session = Depends(get_session),
) -> QuizStudentResultDetail:
    teacher_uid = require_role(decoded_token, "teacher")
    validate_active_account(session, teacher_uid, "teacher")
    return grade_student_quiz_essays(
        session, quiz_id, student_uid, teacher_uid, body
    )
