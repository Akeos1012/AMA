import logging
from datetime import datetime, timedelta, timezone
from hashlib import sha256
from typing import Any

from fastapi import HTTPException, status
from firebase_admin import firestore
from google.cloud.firestore_v1 import FieldFilter
from pydantic import ValidationError
from google.api_core.exceptions import AlreadyExists
from google.cloud.firestore_v1 import SERVER_TIMESTAMP

from app.models.student_quiz import (
    StudentQuizListResponse,
    StudentQuizAttemptSaveRequest,
    StudentQuizAttemptSaveResponse,
    StudentQuizResponse,
    StudentQuizSubmissionRequest,
    StudentQuizSubmissionResponse,
)
from app.services.lesson_access_service import (
    has_active_assignment,
    require_active_class,
    require_active_subject,
)
from app.services.lesson_service import aware_datetime
from app.validation.lesson_validation import validate_document_id


QUIZ_COLLECTION = "quizzes"
MEMBERSHIP_COLLECTION = "class_memberships"
ATTEMPT_COLLECTION = "quiz_attempts"
ATTEMPT_START_COLLECTION = "quiz_attempt_starts"
ATTEMPT_DRAFT_COLLECTION = "quiz_attempt_drafts"
ATTEMPT_COUNTER_COLLECTION = "quiz_attempt_counters"
EXPIRY_BATCH_SIZE = 100
logger = logging.getLogger("app.services.student_quiz_service")


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _active_student_class_ids(database: Any, student_uid: str) -> set[str]:
    memberships = (
        database.collection(MEMBERSHIP_COLLECTION)
        .where(filter=FieldFilter("student_uid", "==", student_uid))
        .where(filter=FieldFilter("status", "==", "active"))
        .stream()
    )
    class_ids: set[str] = set()
    for membership in memberships:
        data = membership.to_dict() or {}
        class_id = data.get("class_id")
        if (
            isinstance(class_id, str)
            and require_active_class(database, class_id) is not None
        ):
            class_ids.add(class_id)
    return class_ids


def _availability_status(
    data: dict[str, Any],
    current_time: datetime,
    answered: bool,
) -> str:
    if answered:
        return "answered"
    opening_at = data.get("opening_at")
    closing_at = data.get("closing_at")
    for value in (opening_at, closing_at):
        if value is not None and (
            not isinstance(value, datetime)
            or value.tzinfo is None
            or value.utcoffset() is None
        ):
            return "closed"
    if opening_at is not None and closing_at is not None and opening_at >= closing_at:
        return "closed"
    if opening_at is not None and current_time < opening_at:
        return "scheduled"
    if closing_at is not None and current_time >= closing_at:
        return "closed"
    return "open"


def _attempt_reference(database: Any, quiz_id: str, student_uid: str):
    attempt_id = sha256(f"{quiz_id}:{student_uid}".encode("utf-8")).hexdigest()
    return database.collection(ATTEMPT_COLLECTION).document(attempt_id)


def _attempt_start_reference(database: Any, quiz_id: str, student_uid: str):
    start_id = sha256(f"{quiz_id}:{student_uid}".encode("utf-8")).hexdigest()
    return database.collection(ATTEMPT_START_COLLECTION).document(start_id)


def _attempt_counter_reference(database: Any, quiz_id: str, student_uid: str):
    counter_id = sha256(f"{quiz_id}:{student_uid}".encode("utf-8")).hexdigest()
    return database.collection(ATTEMPT_COUNTER_COLLECTION).document(counter_id)


def _attempt_deadline(
    quiz_data: dict[str, Any],
    started_at: datetime,
) -> datetime | None:
    deadlines = []
    limit = quiz_data.get("time_limit_minutes")
    if limit is not None:
        if type(limit) is not int or limit < 1:
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Stored quiz settings are invalid.",
            )
        deadlines.append(started_at + timedelta(minutes=limit))

    closing_at = quiz_data.get("closing_at")
    if closing_at is not None:
        if (
            not isinstance(closing_at, datetime)
            or closing_at.tzinfo is None
            or closing_at.utcoffset() is None
        ):
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Stored quiz schedule is invalid.",
            )
        deadlines.append(closing_at)
    return min(deadlines) if deadlines else None


def _remaining_seconds(deadline_at: datetime | None) -> int | None:
    if deadline_at is None:
        return None
    remaining = (deadline_at - utc_now()).total_seconds()
    return max(0, int(remaining + 0.999))


def _student_can_access_quiz(
    database: Any,
    student_uid: str,
    quiz_data: dict[str, Any],
    active_class_ids: set[str] | None = None,
    *,
    require_published: bool = True,
) -> bool:
    if require_published and quiz_data.get("status") != "published":
        return False

    class_id = quiz_data.get("target_class_id") or quiz_data.get("class_id")
    subject_id = quiz_data.get("subject_id")
    if not isinstance(class_id, str) or not isinstance(subject_id, str):
        return False

    available_classes = (
        active_class_ids
        if active_class_ids is not None
        else _active_student_class_ids(database, student_uid)
    )
    if class_id not in available_classes:
        return False
    if require_active_subject(database, subject_id) is None:
        return False
    if not has_active_assignment(database, class_id, subject_id):
        return False
    return True


def _student_question(question: dict[str, Any], question_index: int) -> dict[str, Any]:
    question_type = question.get("type")
    safe_question = {
        "id": question_index,
        "type": question_type,
        "prompt": question.get("prompt"),
    }
    if question_type == "multiple_choice":
        safe_question["options"] = question.get("options")
    return safe_question


def _validated_submission_answers(
    questions: Any,
    submission: StudentQuizSubmissionRequest,
) -> dict[int, Any]:
    if not isinstance(questions, list) or len(submission.answers) != len(questions):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Submit exactly one answer for every quiz question.",
        )

    answers_by_id = {answer.question_id: answer.answer for answer in submission.answers}
    if len(answers_by_id) != len(submission.answers) or set(answers_by_id) != set(
        range(len(questions))
    ):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Each quiz question must have exactly one answer.",
        )

    _validate_answers(questions, answers_by_id)
    return answers_by_id


def _validate_answers(
    questions: Any,
    answers_by_id: dict[int, Any],
    *,
    allow_blank: bool = False,
) -> None:
    if not isinstance(questions, list):
        raise HTTPException(status_code=500, detail="Stored quiz data is invalid.")
    for question_index, answer in answers_by_id.items():
        if question_index < 0 or question_index >= len(questions):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="An answer references an invalid quiz question.",
            )
        question = questions[question_index]
        if not isinstance(question, dict):
            raise HTTPException(status_code=500, detail="Stored quiz data is invalid.")
        if allow_blank and answer == "":
            continue
        question_type = question.get("type")
        if question_type == "multiple_choice":
            valid = isinstance(answer, str) and answer in question.get("options", [])
        elif question_type == "true_false":
            valid = type(answer) is bool
        elif question_type in {"identification", "essay"}:
            valid = isinstance(answer, str) and bool(answer.strip())
        else:
            valid = False
        if not valid:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=f"Answer for question {question_index + 1} is invalid.",
            )


def _attempt_state(database: Any, quiz_id: str, student_uid: str) -> dict[str, Any]:
    counter_snapshot = _attempt_counter_reference(database, quiz_id, student_uid).get()
    if counter_snapshot.exists:
        return counter_snapshot.to_dict() or {}
    legacy_attempt = _attempt_reference(database, quiz_id, student_uid).get()
    return {
        "attempt_count": 1 if legacy_attempt.exists else 0,
        "active_attempt_id": None,
    }


def student_quiz_response(
    quiz_id: str,
    data: dict[str, Any],
    time_remaining_seconds: int | None = None,
    attempt: dict[str, Any] | None = None,
) -> StudentQuizResponse:
    response_data = {
        "id": quiz_id,
        "lesson_id": data.get("lesson_id"),
        "subject_id": data.get("subject_id"),
        "title": data.get("published_title") or data.get("title"),
        "description": data.get("published_description", data.get("description")),
        "student_instructions": data.get("student_instructions"),
        "time_limit_minutes": data.get("time_limit_minutes"),
        "passing_score_percentage": data.get("passing_score_percentage", 70),
        "time_remaining_seconds": time_remaining_seconds,
        "attempt_id": attempt.get("attempt_id") if attempt else None,
        "attempt_number": attempt.get("attempt_number", 1) if attempt else 1,
        "saved_answers": attempt.get("answers", []) if attempt else [],
        "opening_at": (
            aware_datetime(data["opening_at"], "opening_at")
            if data.get("opening_at") is not None
            else None
        ),
        "closing_at": (
            aware_datetime(data["closing_at"], "closing_at")
            if data.get("closing_at") is not None
            else None
        ),
        "grade_level": data.get("published_grade_level"),
        "section": data.get("published_section"),
        "questions": [
            _student_question(question, index)
            for index, question in enumerate(data.get("questions", []))
            if isinstance(question, dict)
        ],
    }
    try:
        return StudentQuizResponse.model_validate(response_data)
    except (TypeError, ValidationError) as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Stored quiz data is invalid.",
        ) from exc


def list_student_quizzes(
    database: Any,
    student_uid: str,
) -> list[StudentQuizListResponse]:
    active_class_ids = _active_student_class_ids(database, student_uid)
    current_time = utc_now()
    quizzes = (
        database.collection(QUIZ_COLLECTION)
        .where(filter=FieldFilter("status", "==", "published"))
        .stream()
    )
    responses: list[StudentQuizListResponse] = []
    for quiz in quizzes:
        data = quiz.to_dict() or {}
        if _student_can_access_quiz(
            database,
            student_uid,
            data,
            active_class_ids=active_class_ids,
        ):
            attempt_state = _attempt_state(database, quiz.id, student_uid)
            attempts_used = attempt_state.get("attempt_count", 0)
            if type(attempts_used) is not int or attempts_used < 0:
                raise HTTPException(status_code=500, detail="Stored quiz data is invalid.")
            active_attempt_id = attempt_state.get("active_attempt_id")
            has_active_attempt = isinstance(active_attempt_id, str)
            max_attempts = data.get("max_attempts", 1)
            if type(max_attempts) is not int or max_attempts < 1:
                raise HTTPException(status_code=500, detail="Stored quiz settings are invalid.")
            attempts_remaining = max(0, max_attempts - attempts_used)
            status_value = _availability_status(
                data,
                current_time,
                answered=attempts_remaining == 0 and not has_active_attempt,
            )
            response_data = {
                "id": quiz.id,
                "title": data.get("published_title") or data.get("title"),
                "description": data.get(
                    "published_description",
                    data.get("description"),
                ),
                "student_instructions": data.get("student_instructions"),
                "time_limit_minutes": data.get("time_limit_minutes"),
                "passing_score_percentage": data.get("passing_score_percentage", 70),
                "opening_at": (
                    aware_datetime(data["opening_at"], "opening_at")
                    if data.get("opening_at") is not None
                    else None
                ),
                "closing_at": (
                    aware_datetime(data["closing_at"], "closing_at")
                    if data.get("closing_at") is not None
                    else None
                ),
                "grade_level": data.get("published_grade_level"),
                "section": data.get("published_section"),
                "status": status_value,
                "attempts_used": attempts_used,
                "attempts_remaining": attempts_remaining,
                "has_in_progress_attempt": has_active_attempt,
                "results_released": data.get("results_released", False) is True,
            }
            try:
                responses.append(StudentQuizListResponse.model_validate(response_data))
            except (TypeError, ValidationError) as exc:
                raise HTTPException(
                    status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                    detail="Stored quiz data is invalid.",
                ) from exc
    return sorted(responses, key=lambda item: item.id)


def get_student_quiz(
    database: Any,
    quiz_id: str,
    student_uid: str,
) -> StudentQuizResponse:
    quiz_id = validate_document_id(quiz_id, "quiz ID")
    quiz_ref = database.collection(QUIZ_COLLECTION).document(quiz_id)
    quiz_snapshot = quiz_ref.get()
    if not quiz_snapshot.exists:
        raise HTTPException(status_code=404, detail="Quiz not found.")
    data = quiz_snapshot.to_dict() or {}
    if (
        not _student_can_access_quiz(database, student_uid, data)
        or _availability_status(data, utc_now(), answered=False) != "open"
    ):
        raise HTTPException(status_code=404, detail="Quiz not found.")

    attempt = _start_or_resume_attempt(database, quiz_id, student_uid)
    if attempt is None:
        raise HTTPException(status_code=404, detail="Quiz not found.")
    return student_quiz_response(
        quiz_id,
        data,
        _remaining_seconds(attempt.get("deadline_at")),
        attempt,
    )


def _start_or_resume_attempt(
    database: Any,
    quiz_id: str,
    student_uid: str,
) -> dict[str, Any] | None:
    quiz_ref = database.collection(QUIZ_COLLECTION).document(quiz_id)
    legacy_attempt_ref = _attempt_reference(database, quiz_id, student_uid)
    legacy_start_ref = _attempt_start_reference(database, quiz_id, student_uid)
    counter_ref = _attempt_counter_reference(database, quiz_id, student_uid)
    drafts = database.collection(ATTEMPT_DRAFT_COLLECTION)

    @firestore.transactional
    def start_attempt(transaction):
        quiz_snapshot = quiz_ref.get(transaction=transaction)
        if not quiz_snapshot.exists:
            return None
        quiz_data = quiz_snapshot.to_dict() or {}
        current_time = utc_now()
        if (
            not _student_can_access_quiz(database, student_uid, quiz_data)
            or _availability_status(quiz_data, current_time, answered=False) != "open"
        ):
            return None

        counter_snapshot = counter_ref.get(transaction=transaction)
        counter = counter_snapshot.to_dict() or {}
        active_attempt_id = counter.get("active_attempt_id")
        if isinstance(active_attempt_id, str):
            active_ref = drafts.document(active_attempt_id)
            active_snapshot = active_ref.get(transaction=transaction)
            if active_snapshot.exists:
                active_data = active_snapshot.to_dict() or {}
                if active_data.get("status") == "in_progress":
                    active_data["attempt_id"] = active_snapshot.id
                    return active_data

        attempt_count = counter.get("attempt_count", 0)
        if not counter_snapshot.exists:
            legacy_attempt = legacy_attempt_ref.get(transaction=transaction)
            attempt_count = 1 if legacy_attempt.exists else 0
        if type(attempt_count) is not int or attempt_count < 0:
            raise HTTPException(status_code=500, detail="Stored quiz attempt data is invalid.")

        max_attempts = quiz_data.get("max_attempts", 1)
        if type(max_attempts) is not int or max_attempts < 1:
            raise HTTPException(status_code=500, detail="Stored quiz settings are invalid.")
        if attempt_count >= max_attempts:
            return None

        started_at = current_time
        next_attempt_number = attempt_count + 1
        if not counter_snapshot.exists:
            legacy_attempt = legacy_attempt_ref.get(transaction=transaction)
            legacy_start = legacy_start_ref.get(transaction=transaction)
            if not legacy_attempt.exists and legacy_start.exists:
                legacy_start_data = legacy_start.to_dict() or {}
                old_started_at = legacy_start_data.get("started_at")
                if isinstance(old_started_at, datetime) and old_started_at.tzinfo:
                    started_at = old_started_at
                    next_attempt_number = 1
                    attempt_count = 0

        attempt_ref = drafts.document()
        attempt_id = attempt_ref.id
        if started_at != current_time:
            attempt_ref = drafts.document(
                sha256(f"{quiz_id}:{student_uid}".encode("utf-8")).hexdigest()
            )
            attempt_id = attempt_ref.id
        deadline_at = _attempt_deadline(quiz_data, started_at)
        attempt_data = {
            "quiz_id": quiz_id,
            "student_uid": student_uid,
            "attempt_id": attempt_id,
            "attempt_number": next_attempt_number,
            "status": "in_progress",
            "started_at": started_at,
            "deadline_at": deadline_at,
            "answers": [],
            "updated_at": SERVER_TIMESTAMP,
        }
        transaction.create(attempt_ref, attempt_data)
        counter_data = {
            "quiz_id": quiz_id,
            "student_uid": student_uid,
            "attempt_count": attempt_count + 1,
            "active_attempt_id": attempt_id,
            "updated_at": SERVER_TIMESTAMP,
        }
        if counter_snapshot.exists:
            transaction.update(counter_ref, counter_data)
        else:
            transaction.create(counter_ref, counter_data)
        transaction.update(quiz_ref, {"updated_at": SERVER_TIMESTAMP})
        return attempt_data

    return start_attempt(database.transaction())


def save_student_quiz_attempt(
    database: Any,
    quiz_id: str,
    student_uid: str,
    attempt_id: str,
    request: StudentQuizAttemptSaveRequest,
) -> StudentQuizAttemptSaveResponse:
    quiz_id = validate_document_id(quiz_id, "quiz ID")
    attempt_id = validate_document_id(attempt_id, "attempt ID")
    quiz_ref = database.collection(QUIZ_COLLECTION).document(quiz_id)
    attempt_ref = database.collection(ATTEMPT_DRAFT_COLLECTION).document(attempt_id)
    supplied_answers = {answer.question_id: answer.answer for answer in request.answers}
    if len(supplied_answers) != len(request.answers):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Each quiz question can be saved only once per request.",
        )

    @firestore.transactional
    def save_answers(transaction):
        quiz_snapshot = quiz_ref.get(transaction=transaction)
        attempt_snapshot = attempt_ref.get(transaction=transaction)
        if not quiz_snapshot.exists or not attempt_snapshot.exists:
            raise HTTPException(status_code=404, detail="Quiz attempt not found.")
        quiz_data = quiz_snapshot.to_dict() or {}
        attempt_data = attempt_snapshot.to_dict() or {}
        if (
            attempt_data.get("quiz_id") != quiz_id
            or attempt_data.get("student_uid") != student_uid
            or attempt_data.get("status") != "in_progress"
            or not _student_can_access_quiz(database, student_uid, quiz_data)
        ):
            raise HTTPException(status_code=404, detail="Quiz attempt not found.")
        deadline_at = attempt_data.get("deadline_at")
        if deadline_at is not None and (
            not isinstance(deadline_at, datetime)
            or deadline_at.tzinfo is None
            or deadline_at <= utc_now()
        ):
            raise HTTPException(status_code=409, detail="The quiz time limit has expired.")

        questions = quiz_data.get("questions")
        _validate_answers(questions, supplied_answers, allow_blank=True)
        merged_answers = {
            item["question_id"]: item["answer"]
            for item in attempt_data.get("answers", [])
            if isinstance(item, dict)
            and isinstance(item.get("question_id"), int)
        }
        for question_id, answer in supplied_answers.items():
            if answer == "":
                merged_answers.pop(question_id, None)
            else:
                merged_answers[question_id] = answer
        updated_at = utc_now()
        transaction.update(
            attempt_ref,
            {
                "answers": [
                    {"question_id": index, "answer": merged_answers[index]}
                    for index in sorted(merged_answers)
                ],
                "updated_at": SERVER_TIMESTAMP,
            },
        )
        transaction.update(quiz_ref, {"updated_at": SERVER_TIMESTAMP})
        return updated_at

    saved_at = save_answers(database.transaction())
    return StudentQuizAttemptSaveResponse(attempt_id=attempt_id, saved_at=saved_at)


def submit_student_quiz(
    database: Any,
    quiz_id: str,
    student_uid: str,
    submission: StudentQuizSubmissionRequest,
) -> StudentQuizSubmissionResponse:
    quiz_id = validate_document_id(quiz_id, "quiz ID")
    quiz_ref = database.collection(QUIZ_COLLECTION).document(quiz_id)
    counter_ref = _attempt_counter_reference(database, quiz_id, student_uid)
    attempt_id = submission.attempt_id
    if attempt_id is None:
        counter = counter_ref.get().to_dict() or {}
        attempt_id = counter.get("active_attempt_id")
    if not isinstance(attempt_id, str):
        quiz_snapshot = quiz_ref.get()
        quiz_data = quiz_snapshot.to_dict() or {} if quiz_snapshot.exists else {}
        if quiz_data.get("time_limit_minutes") is not None:
            raise HTTPException(
                status_code=409,
                detail="Open the quiz before submitting answers.",
            )
        started_attempt = _start_or_resume_attempt(database, quiz_id, student_uid)
        if started_attempt is None:
            quiz_snapshot = quiz_ref.get()
            quiz_data = quiz_snapshot.to_dict() or {} if quiz_snapshot.exists else {}
            attempt_state = _attempt_state(database, quiz_id, student_uid)
            if (
                _student_can_access_quiz(database, student_uid, quiz_data)
                and attempt_state.get("attempt_count", 0)
                >= quiz_data.get("max_attempts", 1)
            ):
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="This quiz has no attempts remaining.",
                )
            raise HTTPException(status_code=404, detail="Quiz not found.")
        attempt_id = started_attempt["attempt_id"]
    attempt_id = validate_document_id(attempt_id, "attempt ID")
    attempt_ref = database.collection(ATTEMPT_DRAFT_COLLECTION).document(attempt_id)
    submitted_ref = database.collection(ATTEMPT_COLLECTION).document(attempt_id)

    try:
        @firestore.transactional
        def save_submission(transaction):
            snapshot = quiz_ref.get(transaction=transaction)
            attempt_snapshot = attempt_ref.get(transaction=transaction)
            counter_snapshot = counter_ref.get(transaction=transaction)
            if not snapshot.exists or not attempt_snapshot.exists:
                raise HTTPException(status_code=404, detail="Quiz not found.")
            data = snapshot.to_dict() or {}
            attempt_data = attempt_snapshot.to_dict() or {}
            counter_data = counter_snapshot.to_dict() or {}
            if (
                not _student_can_access_quiz(database, student_uid, data)
                or attempt_data.get("quiz_id") != quiz_id
                or attempt_data.get("student_uid") != student_uid
                or attempt_data.get("status") != "in_progress"
                or counter_data.get("active_attempt_id") != attempt_id
            ):
                raise HTTPException(status_code=404, detail="Quiz attempt not found.")

            deadline_at = attempt_data.get("deadline_at")
            if deadline_at is not None and (
                not isinstance(deadline_at, datetime)
                or deadline_at.tzinfo is None
                or deadline_at <= utc_now()
            ):
                raise HTTPException(
                    status_code=409,
                    detail="The quiz time limit has expired.",
                )
            if _availability_status(data, utc_now(), answered=False) != "open":
                raise HTTPException(status_code=409, detail="The quiz is no longer available.")

            questions = data.get("questions")
            answers_by_id = _validated_submission_answers(questions, submission)
            transaction.create(
                submitted_ref,
                {
                    "quiz_id": quiz_id,
                    "student_uid": student_uid,
                    "attempt_id": attempt_id,
                    "attempt_number": attempt_data.get("attempt_number", 1),
                    "answers": [
                        {"question_id": index, "answer": answers_by_id[index]}
                        for index in range(len(questions))
                    ],
                    "submitted_at": SERVER_TIMESTAMP,
                    "deadline_at": deadline_at,
                    "delivery_mode": data.get("delivery_mode", "assignment"),
                    "session_id": None,
                },
            )
            transaction.update(
                attempt_ref,
                {"status": "submitted", "submitted_at": SERVER_TIMESTAMP},
            )
            transaction.update(
                counter_ref,
                {"active_attempt_id": None, "updated_at": SERVER_TIMESTAMP},
            )
            transaction.update(quiz_ref, {"updated_at": SERVER_TIMESTAMP})
            return attempt_data.get("attempt_number", 1)

        submitted_attempt_number = save_submission(database.transaction())
    except AlreadyExists:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="This quiz has already been submitted.",
        ) from None
    return StudentQuizSubmissionResponse(
        id=quiz_id,
        status="answered",
        attempt_id=attempt_id,
        attempt_number=submitted_attempt_number,
    )


def finalize_expired_attempt(database: Any, attempt_id: str) -> bool:
    attempt_id = validate_document_id(attempt_id, "attempt ID")
    attempt_ref = database.collection(ATTEMPT_DRAFT_COLLECTION).document(attempt_id)

    @firestore.transactional
    def finalize(transaction):
        attempt_snapshot = attempt_ref.get(transaction=transaction)
        if not attempt_snapshot.exists:
            return False
        attempt_data = attempt_snapshot.to_dict() or {}
        if attempt_data.get("status") != "in_progress":
            return False
        deadline_at = attempt_data.get("deadline_at")
        if not isinstance(deadline_at, datetime) or deadline_at > utc_now():
            return False

        quiz_id = attempt_data.get("quiz_id")
        student_uid = attempt_data.get("student_uid")
        if not isinstance(quiz_id, str) or not isinstance(student_uid, str):
            raise ValueError("Expired quiz attempt has invalid ownership data.")
        quiz_ref = database.collection(QUIZ_COLLECTION).document(quiz_id)
        quiz_snapshot = quiz_ref.get(transaction=transaction)
        if not quiz_snapshot.exists:
            raise ValueError("Expired quiz attempt references a missing quiz.")
        quiz_data = quiz_snapshot.to_dict() or {}
        counter_ref = _attempt_counter_reference(database, quiz_id, student_uid)
        counter_snapshot = counter_ref.get(transaction=transaction)
        counter_data = counter_snapshot.to_dict() or {}
        questions = quiz_data.get("questions")
        if not isinstance(questions, list):
            raise ValueError("Expired quiz attempt references invalid questions.")
        answers_by_id = {
            item["question_id"]: item["answer"]
            for item in attempt_data.get("answers", [])
            if isinstance(item, dict)
            and isinstance(item.get("question_id"), int)
            and isinstance(item.get("answer"), (str, bool))
        }
        answers = [
            {"question_id": index, "answer": answers_by_id.get(index, "")}
            for index in range(len(questions))
        ]
        submitted_ref = database.collection(ATTEMPT_COLLECTION).document(attempt_id)
        transaction.create(
            submitted_ref,
            {
                "quiz_id": quiz_id,
                "student_uid": student_uid,
                "attempt_id": attempt_id,
                "attempt_number": attempt_data.get("attempt_number", 1),
                "answers": answers,
                "submitted_at": SERVER_TIMESTAMP,
                "deadline_at": deadline_at,
                "delivery_mode": quiz_data.get("delivery_mode", "assignment"),
                "session_id": None,
                "auto_submitted": True,
            },
        )
        transaction.update(
            attempt_ref,
            {
                "status": "submitted",
                "submitted_at": SERVER_TIMESTAMP,
                "deadline_at": None,
            },
        )
        if counter_data.get("active_attempt_id") == attempt_id:
            transaction.update(
                counter_ref,
                {"active_attempt_id": None, "updated_at": SERVER_TIMESTAMP},
            )
        transaction.update(quiz_ref, {"updated_at": SERVER_TIMESTAMP})
        return True

    return finalize(database.transaction())


def run_expiry_sweep(database: Any, batch_size: int = EXPIRY_BATCH_SIZE) -> int:
    if type(batch_size) is not int or batch_size < 1:
        raise ValueError("Expiry sweep batch size must be a positive integer.")
    expired_attempts = (
        database.collection(ATTEMPT_DRAFT_COLLECTION)
        .where(filter=FieldFilter("deadline_at", "<=", utc_now()))
        .limit(batch_size)
        .stream()
    )
    finalized = 0
    for snapshot in expired_attempts:
        try:
            if finalize_expired_attempt(database, snapshot.id):
                finalized += 1
        except Exception:
            logger.exception(
                "Failed to finalize expired quiz attempt %s",
                snapshot.id,
            )
            database.collection(ATTEMPT_DRAFT_COLLECTION).document(snapshot.id).update(
                {"last_processing_error_at": SERVER_TIMESTAMP}
            )
    return finalized
