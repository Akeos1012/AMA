from typing import Any

from fastapi import APIRouter, Depends

from app.api.auth import verify_firebase_token
from app.api.lessons import require_role
from app.models.student_quiz import (
    StudentQuizListResponse,
    StudentQuizResponse,
    StudentQuizSubmissionRequest,
    StudentQuizSubmissionResponse,
)
from app.models.quiz_results import (
    QuizEssayGradeRequest,
    QuizResultsResponse,
    QuizStudentResultDetail,
)
from app.services.lesson_access_service import validate_active_account
from app.services.quiz_results_service import (
    get_student_quiz_result,
    grade_student_quiz_essays,
    list_quiz_results,
)
from app.services.student_quiz_service import (
    get_student_quiz,
    list_student_quizzes,
    submit_student_quiz,
)
from firebase_admin import auth as firebase_auth, firestore


router = APIRouter()


def get_database():
    return firestore.client()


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
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
) -> QuizStudentResultDetail:
    teacher_uid = require_role(decoded_token, "teacher")
    database = get_database()
    validate_active_account(database, teacher_uid, "teacher")
    return get_student_quiz_result(database, quiz_id, student_uid, teacher_uid)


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
