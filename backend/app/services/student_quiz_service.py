import logging
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

from fastapi import HTTPException, status
from pydantic import ValidationError
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, func, select

from app.db.models import (
    ClassMembership,
    Lesson,
    Quiz,
    QuizAttempt,
    QuizAttemptDraft,
    QuizSection,
)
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
    module_audience_class_ids,
    require_active_class,
    require_active_subject,
)
from app.services.lesson_service import aware_datetime
from app.services.quiz_scoring import question_points
from app.services.worker_backoff import FailureBackoff
from app.validation.lesson_validation import validate_document_id

EXPIRY_BATCH_SIZE = 100
logger = logging.getLogger("app.services.student_quiz_service")


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _active_student_class_ids(session: Session, student_uid: str) -> set[str]:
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


def _availability_status(
    data: dict[str, Any],
    current_time: datetime,
    answered: bool,
) -> str:
    if answered:
        return "answered"
    opening_at = data.get("opening_at")
    closing_at = data.get("closing_at")
    if opening_at is not None and closing_at is not None and opening_at >= closing_at:
        return "closed"
    if opening_at is not None and current_time < opening_at:
        return "scheduled"
    if closing_at is not None and current_time >= closing_at:
        return "closed"
    return "open"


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
        deadlines.append(closing_at)
    return min(deadlines) if deadlines else None


def _remaining_seconds(deadline_at: datetime | None) -> int | None:
    if deadline_at is None:
        return None
    remaining = (deadline_at - utc_now()).total_seconds()
    return max(0, int(remaining + 0.999))


def _quiz_audience_class_ids(session: Session, quiz_data: dict[str, Any]) -> set[str]:
    """Sections the quiz is published to, falling back to its single
    primary section (realtime quizzes and older rows have no stored set)."""
    quiz_id = quiz_data.get("id")
    stored: set[str] = set()
    if isinstance(quiz_id, str) and quiz_id:
        stored = set(
            session.exec(
                select(QuizSection.class_id).where(QuizSection.quiz_id == quiz_id)
            ).all()
        )
    if stored:
        return stored
    primary = quiz_data.get("target_class_id") or quiz_data.get("class_id")
    return {primary} if isinstance(primary, str) and primary else set()


def _is_latest_checkpoint_version(
    session: Session, quiz_data: dict[str, Any], class_id: str
) -> bool:
    module_id = quiz_data.get("source_module_id")
    if not isinstance(module_id, str) or not module_id:
        return True
    newest = session.exec(
        select(func.max(Quiz.formative_version))
        .select_from(Quiz)
        .join(QuizSection, QuizSection.quiz_id == Quiz.id)
        .where(Quiz.assessment_kind == "module_checkpoint")
        .where(Quiz.source_module_id == module_id)
        .where(Quiz.status == "published")
        .where(QuizSection.class_id == class_id)
    ).one()
    return newest is None or quiz_data.get("formative_version", 1) >= newest


def _has_in_progress_attempt(session: Session, quiz_id: Any, student_uid: str) -> bool:
    if not isinstance(quiz_id, str):
        return False
    return session.exec(
        select(QuizAttemptDraft.id)
        .where(QuizAttemptDraft.quiz_id == quiz_id)
        .where(QuizAttemptDraft.student_uid == student_uid)
        .where(QuizAttemptDraft.status == "in_progress")
        .limit(1)
    ).first() is not None


def _student_can_access_quiz(
    session: Session,
    student_uid: str,
    quiz_data: dict[str, Any],
    active_class_ids: set[str] | None = None,
    *,
    require_published: bool = True,
) -> bool:
    if require_published and quiz_data.get("status") != "published":
        return False

    subject_id = quiz_data.get("subject_id")
    if not isinstance(subject_id, str):
        return False

    available_classes = (
        active_class_ids
        if active_class_ids is not None
        else _active_student_class_ids(session, student_uid)
    )
    candidates = _quiz_audience_class_ids(session, quiz_data) & available_classes

    # A quiz under a lesson in a module is only visible in sections where
    # that module is published. Results and teacher-run realtime sessions
    # (require_published=False) are deliberately not affected.
    if require_published and candidates:
        lesson_id = quiz_data.get("lesson_id")
        lesson = session.get(Lesson, lesson_id) if isinstance(lesson_id, str) else None
        if lesson is not None and lesson.module_id is not None:
            candidates &= module_audience_class_ids(session, lesson.module_id)

    # Only the newest published checkpoint version of a module is open in
    # each section (the list already hides older ones). A student who
    # started an older version before the new one appeared may finish it.
    if (
        require_published
        and candidates
        and quiz_data.get("assessment_kind") == "module_checkpoint"
        and not _has_in_progress_attempt(session, quiz_data.get("id"), student_uid)
    ):
        candidates = {
            class_id
            for class_id in candidates
            if _is_latest_checkpoint_version(session, quiz_data, class_id)
        }

    if not candidates:
        return False
    if require_active_subject(session, subject_id) is None:
        return False
    return any(
        has_active_assignment(session, class_id, subject_id) for class_id in candidates
    )


def _student_question(question: dict[str, Any], question_index: int) -> dict[str, Any]:
    question_type = question.get("type")
    safe_question = {
        "id": question_index,
        "type": question_type,
        "prompt": question.get("prompt"),
    }
    try:
        safe_question["points"] = question_points(question)
    except ValueError:
        raise HTTPException(status_code=500, detail="Stored quiz data is invalid.") from None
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


def _attempt_count(session: Session, quiz_id: str, student_uid: str) -> int:
    return session.exec(
        select(func.count())
        .select_from(QuizAttempt)
        .where(QuizAttempt.quiz_id == quiz_id)
        .where(QuizAttempt.student_uid == student_uid)
    ).one()


def _active_draft(
    session: Session, quiz_id: str, student_uid: str, *, for_update: bool = False
) -> QuizAttemptDraft | None:
    statement = (
        select(QuizAttemptDraft)
        .where(QuizAttemptDraft.quiz_id == quiz_id)
        .where(QuizAttemptDraft.student_uid == student_uid)
        .where(QuizAttemptDraft.status == "in_progress")
    )
    if for_update:
        statement = statement.with_for_update()
    return session.exec(statement).first()


def student_quiz_response(
    quiz_id: str,
    data: dict[str, Any],
    time_remaining_seconds: int | None = None,
    attempt: QuizAttemptDraft | None = None,
) -> StudentQuizResponse:
    response_data = {
        "id": quiz_id,
        "lesson_id": data.get("lesson_id"),
        "subject_id": data.get("subject_id"),
        "assessment_kind": data.get("assessment_kind", "official"),
        "source_module_id": data.get("source_module_id"),
        "formative_version": data.get("formative_version", 1),
        "title": data.get("published_title") or data.get("title"),
        "description": data.get("published_description", data.get("description")),
        "student_instructions": data.get("student_instructions"),
        "time_limit_minutes": data.get("time_limit_minutes"),
        "passing_score_percentage": data.get("passing_score_percentage", 70),
        "time_remaining_seconds": time_remaining_seconds,
        "attempt_id": attempt.id if attempt else None,
        "attempt_number": attempt.attempt_number if attempt else 1,
        "saved_answers": attempt.answers if attempt else [],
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
    session: Session,
    student_uid: str,
) -> list[StudentQuizListResponse]:
    active_class_ids = _active_student_class_ids(session, student_uid)
    current_time = utc_now()
    quizzes = session.exec(select(Quiz).where(Quiz.status == "published")).all()
    latest_checkpoint_versions: dict[tuple[str, str], int] = {}
    for quiz in quizzes:
        if quiz.assessment_kind == "module_checkpoint" and quiz.source_module_id:
            for class_id in _quiz_audience_class_ids(
                session, quiz.model_dump()
            ):
                key = (quiz.source_module_id, class_id)
                latest_checkpoint_versions[key] = max(
                    latest_checkpoint_versions.get(key, 0),
                    quiz.formative_version,
                )
    responses: list[StudentQuizListResponse] = []
    for quiz in quizzes:
        data = quiz.model_dump()
        if data.get("assessment_kind") == "module_checkpoint":
            module_id = data.get("source_module_id")
            current_class_ids = _quiz_audience_class_ids(session, data) & active_class_ids
            if not any(
                data.get("formative_version")
                == latest_checkpoint_versions.get((module_id, class_id))
                for class_id in current_class_ids
            ):
                continue
        if not _student_can_access_quiz(
            session, student_uid, data, active_class_ids=active_class_ids
        ):
            continue

        attempts_used = _attempt_count(session, quiz.id, student_uid)
        active_draft = _active_draft(session, quiz.id, student_uid)
        has_active_attempt = active_draft is not None
        unlimited_attempts = data.get("assessment_kind") == "lesson_practice"
        max_attempts = data.get("max_attempts", 1)
        attempts_remaining = (
            1 if unlimited_attempts else max(0, max_attempts - attempts_used)
        )
        status_value = _availability_status(
            data,
            current_time,
            answered=(
                not unlimited_attempts
                and attempts_remaining == 0
                and not has_active_attempt
            ),
        )
        response_data = {
            "id": quiz.id,
            "title": data.get("published_title") or data.get("title"),
            "assessment_kind": data.get("assessment_kind", "official"),
            "source_module_id": data.get("source_module_id"),
            "formative_version": data.get("formative_version", 1),
            "description": data.get("published_description", data.get("description")),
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
            "unlimited_attempts": unlimited_attempts,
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
    session: Session,
    quiz_id: str,
    student_uid: str,
) -> StudentQuizResponse:
    quiz_id = validate_document_id(quiz_id, "quiz ID")
    quiz = session.get(Quiz, quiz_id)
    if quiz is None:
        raise HTTPException(status_code=404, detail="Quiz not found.")
    data = quiz.model_dump()
    if (
        not _student_can_access_quiz(session, student_uid, data)
        or _availability_status(data, utc_now(), answered=False) != "open"
    ):
        raise HTTPException(status_code=404, detail="Quiz not found.")

    attempt = _start_or_resume_attempt(session, quiz_id, student_uid)
    if attempt is None:
        raise HTTPException(status_code=404, detail="Quiz not found.")
    return student_quiz_response(
        quiz_id,
        data,
        _remaining_seconds(attempt.deadline_at),
        attempt,
    )


def _start_or_resume_attempt(
    session: Session,
    quiz_id: str,
    student_uid: str,
) -> QuizAttemptDraft | None:
    quiz = session.exec(
        select(Quiz).where(Quiz.id == quiz_id).with_for_update()
    ).first()
    if quiz is None:
        return None
    quiz_data = quiz.model_dump()
    current_time = utc_now()
    if (
        not _student_can_access_quiz(session, student_uid, quiz_data)
        or _availability_status(quiz_data, current_time, answered=False) != "open"
    ):
        return None

    active_draft = _active_draft(session, quiz_id, student_uid, for_update=True)
    if active_draft is not None:
        return active_draft

    attempt_count = _attempt_count(session, quiz_id, student_uid)
    max_attempts = quiz_data.get("max_attempts", 1)
    if (
        quiz_data.get("assessment_kind") != "lesson_practice"
        and attempt_count >= max_attempts
    ):
        return None

    started_at = current_time
    deadline_at = _attempt_deadline(quiz_data, started_at)
    draft = QuizAttemptDraft(
        id=str(uuid.uuid4()),
        quiz_id=quiz_id,
        student_uid=student_uid,
        status="in_progress",
        answers=[],
        attempt_number=attempt_count + 1,
        deadline_at=deadline_at,
        started_at=started_at,
    )
    session.add(draft)
    quiz.updated_at = current_time
    session.add(quiz)
    try:
        session.commit()
    except IntegrityError:
        session.rollback()
        # Lost a race with a concurrent attempt-start; use whichever won.
        return _active_draft(session, quiz_id, student_uid)
    session.refresh(draft)
    return draft


def save_student_quiz_attempt(
    session: Session,
    quiz_id: str,
    student_uid: str,
    attempt_id: str,
    request: StudentQuizAttemptSaveRequest,
) -> StudentQuizAttemptSaveResponse:
    quiz_id = validate_document_id(quiz_id, "quiz ID")
    attempt_id = validate_document_id(attempt_id, "attempt ID")
    supplied_answers = {answer.question_id: answer.answer for answer in request.answers}
    if len(supplied_answers) != len(request.answers):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Each quiz question can be saved only once per request.",
        )

    quiz = session.get(Quiz, quiz_id)
    draft = session.exec(
        select(QuizAttemptDraft).where(QuizAttemptDraft.id == attempt_id).with_for_update()
    ).first()
    if quiz is None or draft is None:
        raise HTTPException(status_code=404, detail="Quiz attempt not found.")
    quiz_data = quiz.model_dump()
    if (
        draft.quiz_id != quiz_id
        or draft.student_uid != student_uid
        or draft.status != "in_progress"
        or not _student_can_access_quiz(session, student_uid, quiz_data)
    ):
        raise HTTPException(status_code=404, detail="Quiz attempt not found.")
    deadline_at = draft.deadline_at
    if deadline_at is not None and deadline_at <= utc_now():
        raise HTTPException(status_code=409, detail="The quiz time limit has expired.")

    questions = quiz_data.get("questions")
    _validate_answers(questions, supplied_answers, allow_blank=True)
    merged_answers = {
        item["question_id"]: item["answer"]
        for item in draft.answers
        if isinstance(item, dict) and isinstance(item.get("question_id"), int)
    }
    for question_id, answer in supplied_answers.items():
        if answer == "":
            merged_answers.pop(question_id, None)
        else:
            merged_answers[question_id] = answer

    updated_at = utc_now()
    draft.answers = [
        {"question_id": index, "answer": merged_answers[index]}
        for index in sorted(merged_answers)
    ]
    session.add(draft)
    quiz.updated_at = updated_at
    session.add(quiz)
    session.commit()
    return StudentQuizAttemptSaveResponse(attempt_id=attempt_id, saved_at=updated_at)


def submit_student_quiz(
    session: Session,
    quiz_id: str,
    student_uid: str,
    submission: StudentQuizSubmissionRequest,
) -> StudentQuizSubmissionResponse:
    quiz_id = validate_document_id(quiz_id, "quiz ID")
    attempt_id = submission.attempt_id
    if attempt_id is None:
        active_draft = _active_draft(session, quiz_id, student_uid)
        attempt_id = active_draft.id if active_draft else None
    if not isinstance(attempt_id, str):
        quiz = session.get(Quiz, quiz_id)
        quiz_data = quiz.model_dump() if quiz else {}
        if quiz_data.get("time_limit_minutes") is not None:
            raise HTTPException(
                status_code=409,
                detail="Open the quiz before submitting answers.",
            )
        started_draft = _start_or_resume_attempt(session, quiz_id, student_uid)
        if started_draft is None:
            quiz = session.get(Quiz, quiz_id)
            quiz_data = quiz.model_dump() if quiz else {}
            attempts_used = _attempt_count(session, quiz_id, student_uid)
            if (
                _student_can_access_quiz(session, student_uid, quiz_data)
                and quiz_data.get("assessment_kind") != "lesson_practice"
                and attempts_used >= quiz_data.get("max_attempts", 1)
            ):
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="This quiz has no attempts remaining.",
                )
            raise HTTPException(status_code=404, detail="Quiz not found.")
        attempt_id = started_draft.id
    attempt_id = validate_document_id(attempt_id, "attempt ID")

    quiz = session.exec(
        select(Quiz).where(Quiz.id == quiz_id).with_for_update()
    ).first()
    draft = session.exec(
        select(QuizAttemptDraft).where(QuizAttemptDraft.id == attempt_id).with_for_update()
    ).first()
    if quiz is None or draft is None:
        raise HTTPException(status_code=404, detail="Quiz not found.")
    data = quiz.model_dump()
    if (
        not _student_can_access_quiz(session, student_uid, data)
        or draft.quiz_id != quiz_id
        or draft.student_uid != student_uid
        or draft.status != "in_progress"
    ):
        raise HTTPException(status_code=404, detail="Quiz attempt not found.")

    deadline_at = draft.deadline_at
    if deadline_at is not None and deadline_at <= utc_now():
        raise HTTPException(status_code=409, detail="The quiz time limit has expired.")
    if _availability_status(data, utc_now(), answered=False) != "open":
        raise HTTPException(status_code=409, detail="The quiz is no longer available.")

    questions = data.get("questions")
    answers_by_id = _validated_submission_answers(questions, submission)

    existing_submission = session.get(QuizAttempt, attempt_id)
    if existing_submission is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="This quiz has already been submitted.",
        )

    now = utc_now()
    submitted = QuizAttempt(
        id=attempt_id,
        quiz_id=quiz_id,
        student_uid=student_uid,
        attempt_number=draft.attempt_number,
        answers=[
            {"question_id": index, "answer": answers_by_id[index]}
            for index in range(len(questions))
        ],
        submitted_at=now,
        deadline_at=deadline_at,
        delivery_mode=data.get("delivery_mode", "assignment"),
        session_id=None,
    )
    session.add(submitted)
    draft.status = "submitted"
    session.add(draft)
    quiz.updated_at = now
    session.add(quiz)
    try:
        session.commit()
    except IntegrityError:
        session.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="This quiz has already been submitted.",
        ) from None

    return StudentQuizSubmissionResponse(
        id=quiz_id,
        status="answered",
        attempt_id=attempt_id,
        attempt_number=draft.attempt_number,
    )


def finalize_expired_attempt(session: Session, attempt_id: str) -> bool:
    attempt_id = validate_document_id(attempt_id, "attempt ID")
    draft = session.exec(
        select(QuizAttemptDraft).where(QuizAttemptDraft.id == attempt_id).with_for_update()
    ).first()
    if draft is None or draft.status != "in_progress":
        return False
    deadline_at = draft.deadline_at
    if deadline_at is None or deadline_at > utc_now():
        return False

    quiz = session.get(Quiz, draft.quiz_id)
    if quiz is None:
        raise ValueError("Expired quiz attempt references a missing quiz.")
    questions = quiz.questions
    if not isinstance(questions, list):
        raise ValueError("Expired quiz attempt references invalid questions.")
    answers_by_id = {
        item["question_id"]: item["answer"]
        for item in draft.answers
        if isinstance(item, dict)
        and isinstance(item.get("question_id"), int)
        and isinstance(item.get("answer"), (str, bool))
    }
    answers = [
        {"question_id": index, "answer": answers_by_id.get(index, "")}
        for index in range(len(questions))
    ]

    now = utc_now()
    submitted = QuizAttempt(
        id=attempt_id,
        quiz_id=draft.quiz_id,
        student_uid=draft.student_uid,
        attempt_number=draft.attempt_number,
        answers=answers,
        submitted_at=now,
        deadline_at=deadline_at,
        delivery_mode=quiz.delivery_mode,
        session_id=None,
        auto_submitted=True,
    )
    session.add(submitted)
    draft.status = "submitted"
    draft.deadline_at = None
    session.add(draft)
    quiz.updated_at = now
    session.add(quiz)
    session.commit()
    return True


# Attempts that failed to finalize are retried with a growing delay
# (30 s, 1 min, 2 min ... up to 1 h) instead of on every 15 s sweep.
expiry_backoff = FailureBackoff()


def run_expiry_sweep(session: Session, batch_size: int = EXPIRY_BATCH_SIZE) -> int:
    if type(batch_size) is not int or batch_size < 1:
        raise ValueError("Expiry sweep batch size must be a positive integer.")
    statement = (
        select(QuizAttemptDraft)
        .where(QuizAttemptDraft.status == "in_progress")
        .where(QuizAttemptDraft.deadline_at <= utc_now())
        .order_by(QuizAttemptDraft.deadline_at)
        .limit(batch_size)
    )
    blocked = expiry_backoff.blocked_keys()
    if blocked:
        statement = statement.where(QuizAttemptDraft.id.notin_(blocked))
    expired_attempts = session.exec(statement).all()
    finalized = 0
    for draft in expired_attempts:
        attempt_id = draft.id
        try:
            if finalize_expired_attempt(session, attempt_id):
                finalized += 1
            expiry_backoff.record_success(attempt_id)
        except Exception:
            session.rollback()
            count, delay = expiry_backoff.record_failure(attempt_id)
            if count == 1:
                logger.exception(
                    "Failed to finalize expired quiz attempt %s; retrying in %ds.",
                    attempt_id,
                    delay,
                )
            else:
                logger.warning(
                    "Expired quiz attempt %s failed again (%d failures); retrying in %ds.",
                    attempt_id,
                    count,
                    delay,
                )
    return finalized
