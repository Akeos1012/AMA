import logging
import math
import random
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

from fastapi import HTTPException, status
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, select

from app.db.models import (
    Quiz,
    RealtimeQuizLock,
    RealtimeQuizParticipant,
    RealtimeQuizResponse,
    RealtimeQuizSession,
    User,
)
from app.models.realtime_quiz import (
    RealtimeAnswerRequest,
    RealtimeAnswerResponse,
    RealtimeParticipant,
    RealtimeSessionResponse,
    RealtimeSessionResultsResponse,
    RealtimeSessionHistoryItem,
)
from app.services.lesson_access_service import (
    has_active_assignment,
    require_active_class,
    require_active_subject,
    teacher_can_manage_lesson,
)
from app.services.quiz_scoring import question_points, realtime_question_score
from app.services.student_quiz_service import (
    _active_student_class_ids,
    _student_can_access_quiz,
    utc_now,
)
from app.validation.lesson_validation import validate_document_id
from app.services.worker_backoff import FailureBackoff

ROOM_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
WAITING_SESSION_TIMEOUT = timedelta(minutes=30)
logger = logging.getLogger("app.services.realtime_quiz_service")


def _validated_question_points(question: dict[str, Any]) -> int:
    try:
        return question_points(question)
    except ValueError:
        raise HTTPException(
            status_code=500,
            detail="Stored realtime quiz is invalid.",
        ) from None


def _session_quiz(session: Session, realtime_session: RealtimeQuizSession) -> dict[str, Any]:
    quiz = session.get(Quiz, realtime_session.quiz_id)
    if quiz is None:
        raise HTTPException(status_code=404, detail="Quiz session not found.")
    quiz_data = quiz.model_dump()
    questions = quiz_data.get("questions")
    if not isinstance(questions, list) or not questions or any(
        not isinstance(question, dict) or question.get("type") == "essay"
        for question in questions
    ):
        raise HTTPException(status_code=500, detail="Stored realtime quiz is invalid.")
    return quiz_data


def _teacher_session(
    session: Session,
    session_id: str,
    teacher_uid: str,
) -> RealtimeQuizSession:
    session_id = validate_document_id(session_id, "session ID")
    record = session.get(RealtimeQuizSession, session_id)
    if record is None:
        raise HTTPException(status_code=404, detail="Realtime session not found.")
    class_id = record.class_id
    subject_id = record.subject_id
    if (
        require_active_class(session, class_id) is None
        or require_active_subject(session, subject_id) is None
        or not teacher_can_manage_lesson(session, teacher_uid, class_id, subject_id)
    ):
        raise HTTPException(status_code=403, detail="You are not authorized for this session.")
    return record


def _random_room_code() -> str:
    return "".join(random.SystemRandom().choice(ROOM_ALPHABET) for _ in range(6))


def create_realtime_session(
    session: Session,
    quiz_id: str,
    teacher_uid: str,
) -> RealtimeSessionResponse:
    quiz_id = validate_document_id(quiz_id, "quiz ID")
    quiz = session.get(Quiz, quiz_id)
    if quiz is None:
        raise HTTPException(status_code=404, detail="Quiz draft not found.")
    if quiz.teacher_id != teacher_uid or quiz.status != "draft":
        raise HTTPException(status_code=404, detail="Quiz draft not found.")
    if quiz.delivery_mode != "realtime":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Only Realtime quizzes can be hosted as live sessions.",
        )
    questions = quiz.questions
    if not isinstance(questions, list) or not questions:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Add questions before hosting a Realtime quiz.",
        )
    if any(not isinstance(q, dict) or q.get("type") == "essay" for q in questions):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Realtime quizzes cannot include essay questions.",
        )
    for question in questions:
        _validated_question_points(question)

    class_id = quiz.target_class_id or quiz.class_id
    subject_id = quiz.subject_id
    if (
        require_active_class(session, class_id) is None
        or require_active_subject(session, subject_id) is None
        or not teacher_can_manage_lesson(session, teacher_uid, class_id, subject_id)
    ):
        raise HTTPException(status_code=403, detail="You are not authorized to host this quiz.")
    if not has_active_assignment(session, class_id, subject_id):
        raise HTTPException(status_code=403, detail="This class is not assigned to the quiz subject.")
    class_data = require_active_class(session, class_id) or {}
    timer = quiz.question_timer_seconds or 20
    max_participants = quiz.max_participants
    if timer < 5 or timer > 300:
        raise HTTPException(status_code=500, detail="Stored realtime settings are invalid.")

    question_order = list(range(len(questions)))
    if quiz.randomize_questions is True:
        random.SystemRandom().shuffle(question_order)
    answer_orders: dict[str, list[str]] = {}
    if quiz.randomize_answers is True:
        for index, question in enumerate(questions):
            options = question.get("options")
            if question.get("type") == "multiple_choice" and isinstance(options, list):
                shuffled = list(options)
                random.SystemRandom().shuffle(shuffled)
                answer_orders[str(index)] = shuffled

    now = utc_now()

    # Acquire (or create) the per-quiz lock row and hold its row lock for the
    # duration of this check-then-insert, so two concurrent "host" requests
    # for the same quiz can't both pass the "no active session" check.
    lock = session.exec(
        select(RealtimeQuizLock).where(RealtimeQuizLock.quiz_id == quiz_id).with_for_update()
    ).first()
    if lock is None:
        lock = RealtimeQuizLock(quiz_id=quiz_id, active_session_id=None)
        session.add(lock)
        session.flush()
        lock = session.exec(
            select(RealtimeQuizLock).where(RealtimeQuizLock.quiz_id == quiz_id).with_for_update()
        ).first()
    if lock.active_session_id:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="A live session is already active for this quiz.",
        )

    for _ in range(10):
        room_code = _random_room_code()
        record = RealtimeQuizSession(
            id=str(uuid.uuid4()),
            quiz_id=quiz_id,
            teacher_uid=teacher_uid,
            class_id=class_id,
            subject_id=subject_id,
            grade_level=class_data.get("grade_level"),
            section=class_data.get("section"),
            title=quiz.title,
            room_code=room_code,
            status="waiting",
            waiting_expires_at=now + WAITING_SESSION_TIMEOUT,
            participants_count=0,
            current_question_index=-1,
            question_order=question_order,
            answer_orders=answer_orders,
            question_timer_seconds=timer,
            max_participants=max_participants,
            allow_late_joining=quiz.allow_late_joining is True,
            display_leaderboard=quiz.display_leaderboard is True,
            show_correct_answers=quiz.show_correct_answers is True,
            auto_advance=quiz.auto_advance is True,
            created_at=now,
            updated_at=now,
        )
        session.add(record)
        try:
            session.flush()
        except IntegrityError:
            session.rollback()
            lock = session.exec(
                select(RealtimeQuizLock).where(RealtimeQuizLock.quiz_id == quiz_id).with_for_update()
            ).first()
            continue

        lock.active_session_id = record.id
        session.add(lock)
        quiz.updated_at = now
        session.add(quiz)
        session.commit()
        return get_realtime_session(session, record.id, teacher_uid=teacher_uid)

    session.rollback()
    raise HTTPException(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        detail="Unable to reserve a unique room code. Please try again.",
    )


def join_realtime_session(
    session: Session,
    room_code: str,
    student_uid: str,
) -> RealtimeSessionResponse:
    normalized_code = room_code.strip().upper()
    if len(normalized_code) != 6 or any(char not in ROOM_ALPHABET for char in normalized_code):
        raise HTTPException(status_code=404, detail="Realtime room not found.")
    realtime_session = session.exec(
        select(RealtimeQuizSession).where(RealtimeQuizSession.room_code == normalized_code)
    ).first()
    if realtime_session is None:
        raise HTTPException(status_code=404, detail="Realtime room not found.")
    session_id = realtime_session.id
    quiz = _session_quiz(session, realtime_session)
    profile = session.get(User, student_uid)
    student_name = (profile.name or profile.display_name) if profile else None
    if not isinstance(student_name, str) or not student_name:
        student_name = student_uid
    active_classes = _active_student_class_ids(session, student_uid)
    if (
        realtime_session.class_id not in active_classes
        or not _student_can_access_quiz(
            session,
            student_uid,
            quiz,
            active_class_ids=active_classes,
            require_published=False,
        )
    ):
        raise HTTPException(status_code=403, detail="This room is not assigned to your class.")

    record = session.exec(
        select(RealtimeQuizSession).where(RealtimeQuizSession.id == session_id).with_for_update()
    ).first()
    if record is None:
        raise HTTPException(status_code=404, detail="Realtime room not found.")
    if record.status not in {"waiting", "active"}:
        raise HTTPException(status_code=409, detail="This realtime session is closed.")

    existing_participant = session.exec(
        select(RealtimeQuizParticipant)
        .where(RealtimeQuizParticipant.session_id == session_id)
        .where(RealtimeQuizParticipant.student_uid == student_uid)
    ).first()
    if existing_participant is None:
        if record.status == "active" and record.allow_late_joining is not True:
            raise HTTPException(status_code=409, detail="This realtime quiz has already started.")
        if record.max_participants is not None and record.participants_count >= record.max_participants:
            raise HTTPException(status_code=409, detail="This realtime room is full.")
        participant = RealtimeQuizParticipant(
            id=str(uuid.uuid4()),
            session_id=session_id,
            student_uid=student_uid,
            display_name=student_name,
            score=0,
            correct_count=0,
            response_time_ms=0,
            joined_at=utc_now(),
        )
        session.add(participant)
        record.participants_count += 1
        record.updated_at = utc_now()
        session.add(record)
        try:
            session.commit()
        except IntegrityError:
            session.rollback()  # lost the race; the other join already succeeded

    return get_realtime_session(session, session_id, student_uid=student_uid)


def _participants(session: Session, session_id: str) -> list[RealtimeParticipant]:
    records = session.exec(
        select(RealtimeQuizParticipant).where(RealtimeQuizParticipant.session_id == session_id)
    ).all()
    return [
        RealtimeParticipant(
            student_uid=record.student_uid,
            name=record.display_name or record.student_uid,
            score=record.score,
            correct_count=record.correct_count,
            joined_at=record.joined_at,
        )
        for record in records
    ]


def _session_view(
    session: Session,
    session_id: str,
    realtime_session: RealtimeQuizSession,
    *,
    teacher_view: bool,
    student_uid: str | None = None,
) -> RealtimeSessionResponse:
    quiz = _session_quiz(session, realtime_session)
    questions = quiz["questions"]
    question_order = realtime_session.question_order
    if (
        not isinstance(question_order, list)
        or len(question_order) != len(questions)
        or any(type(index) is not int or index < 0 or index >= len(questions) for index in question_order)
    ):
        raise HTTPException(status_code=500, detail="Stored realtime session is invalid.")
    participants = _participants(session, session_id)
    sorted_leaderboard = sorted(
        participants,
        key=lambda participant: (-participant.score, -participant.correct_count, participant.name.casefold()),
    )
    leaderboard = []
    previous_score = None
    rank = 0
    for position, participant in enumerate(sorted_leaderboard, 1):
        if participant.score != previous_score:
            rank = position
            previous_score = participant.score
        leaderboard.append(participant.model_copy(update={"rank": rank}))
    question_index = realtime_session.current_question_index
    current_question = None
    correct_answer = None
    answer_revealed = False
    submissions_received = 0
    correct_responses = 0
    incorrect_responses = 0
    student_has_submitted = False
    student_submitted_answer = None
    if 0 <= question_index < len(question_order):
        source_index = question_order[question_index]
        question = questions[source_index]
        options = question.get("options")
        if question.get("type") == "multiple_choice":
            orders = realtime_session.answer_orders or {}
            if isinstance(orders.get(str(source_index)), list):
                options = orders[str(source_index)]
        current_question = {
            "id": source_index,
            "type": question.get("type"),
            "prompt": question.get("prompt"),
            "points": _validated_question_points(question),
            **({"options": options} if question.get("type") == "multiple_choice" else {}),
        }
        current_responses = session.exec(
            select(RealtimeQuizResponse)
            .where(RealtimeQuizResponse.session_id == session_id)
            .where(RealtimeQuizResponse.question_index == question_index)
        ).all()
        submissions_received = len(current_responses)
        correct_responses = sum(response.is_correct for response in current_responses)
        incorrect_responses = submissions_received - correct_responses
        deadline = realtime_session.question_deadline
        answer_revealed = (
            realtime_session.show_correct_answers is True
            and isinstance(deadline, datetime)
            and deadline <= utc_now()
        )
        if answer_revealed:
            correct_answer = question.get("correct_answer")
        if not teacher_view and not answer_revealed:
            correct_responses = 0
            incorrect_responses = 0
        if not teacher_view and isinstance(student_uid, str):
            student_response = session.exec(
                select(RealtimeQuizResponse)
                .where(RealtimeQuizResponse.session_id == session_id)
                .where(RealtimeQuizResponse.student_uid == student_uid)
                .where(RealtimeQuizResponse.question_index == question_index)
            ).first()
            if student_response is not None:
                student_has_submitted = True
                student_submitted_answer = student_response.answer

    return RealtimeSessionResponse(
        session_id=session_id,
        quiz_id=realtime_session.quiz_id,
        title=realtime_session.title or quiz.get("title", "Quiz"),
        room_code=realtime_session.room_code if teacher_view else None,
        status=realtime_session.status,
        participant_count=realtime_session.participants_count or len(participants),
        participants=participants if teacher_view else [],
        current_question_index=question_index,
        question_count=len(questions),
        question_started_at=realtime_session.question_started_at,
        question_deadline=realtime_session.question_deadline,
        current_question=current_question,
        submissions_received=submissions_received,
        correct_responses=correct_responses,
        incorrect_responses=incorrect_responses,
        leaderboard=(
            leaderboard
            if teacher_view
            else [participant.model_copy(update={"student_uid": None}) for participant in leaderboard]
        ) if (teacher_view or realtime_session.display_leaderboard) else [],
        show_correct_answers=realtime_session.show_correct_answers is True,
        display_leaderboard=realtime_session.display_leaderboard is True,
        correct_answer=correct_answer,
        answer_revealed=answer_revealed,
        student_has_submitted=student_has_submitted,
        student_submitted_answer=student_submitted_answer,
    )


def get_realtime_session(
    session: Session,
    session_id: str,
    *,
    teacher_uid: str | None = None,
    student_uid: str | None = None,
) -> RealtimeSessionResponse:
    session_id = validate_document_id(session_id, "session ID")
    record = session.get(RealtimeQuizSession, session_id)
    if record is None:
        raise HTTPException(status_code=404, detail="Realtime session not found.")
    teacher_view = isinstance(teacher_uid, str)
    if teacher_view:
        _teacher_session(session, session_id, teacher_uid)
    else:
        if not isinstance(student_uid, str):
            raise HTTPException(status_code=403, detail="Realtime session access is required.")
        participant = session.exec(
            select(RealtimeQuizParticipant)
            .where(RealtimeQuizParticipant.session_id == session_id)
            .where(RealtimeQuizParticipant.student_uid == student_uid)
        ).first()
        if participant is None:
            raise HTTPException(status_code=403, detail="Join this realtime session first.")
        quiz = _session_quiz(session, record)
        active_classes = _active_student_class_ids(session, student_uid)
        if (
            record.class_id not in active_classes
            or not _student_can_access_quiz(
                session,
                student_uid,
                quiz,
                active_class_ids=active_classes,
                require_published=False,
            )
        ):
            raise HTTPException(status_code=403, detail="Realtime session access was revoked.")
    return _session_view(
        session,
        session_id,
        record,
        teacher_view=teacher_view,
        student_uid=student_uid,
    )


def start_realtime_session(
    session: Session,
    session_id: str,
    teacher_uid: str,
) -> RealtimeSessionResponse:
    record = session.exec(
        select(RealtimeQuizSession).where(RealtimeQuizSession.id == session_id).with_for_update()
    ).first()
    if record is None:
        raise HTTPException(status_code=404, detail="Realtime session not found.")
    _teacher_session(session, session_id, teacher_uid)
    if record.status != "waiting":
        raise HTTPException(status_code=409, detail="Only a waiting session can be started.")
    now = utc_now()
    timer = record.question_timer_seconds or 20
    record.status = "active"
    record.current_question_index = 0
    record.question_started_at = now
    record.question_deadline = now + timedelta(seconds=timer)
    record.paused_elapsed_ms = 0
    record.updated_at = now
    session.add(record)
    session.commit()
    return get_realtime_session(session, session_id, teacher_uid=teacher_uid)


def submit_realtime_answer(
    session: Session,
    session_id: str,
    student_uid: str,
    request: RealtimeAnswerRequest,
) -> RealtimeAnswerResponse:
    session_id = validate_document_id(session_id, "session ID")
    get_realtime_session(session, session_id, student_uid=student_uid)
    record = session.exec(
        select(RealtimeQuizSession).where(RealtimeQuizSession.id == session_id).with_for_update()
    ).first()
    if record is None:
        raise HTTPException(status_code=404, detail="Realtime session not found.")
    question_index = record.current_question_index
    if question_index < 0:
        raise HTTPException(status_code=409, detail="The realtime quiz has not started.")
    participant = session.exec(
        select(RealtimeQuizParticipant)
        .where(RealtimeQuizParticipant.session_id == session_id)
        .where(RealtimeQuizParticipant.student_uid == student_uid)
        .with_for_update()
    ).first()
    if participant is None:
        raise HTTPException(status_code=403, detail="Join this realtime session first.")
    if record.status != "active":
        raise HTTPException(status_code=409, detail="The question is not accepting answers.")

    deadline = record.question_deadline
    started = record.question_started_at
    now = utc_now()
    if not isinstance(deadline, datetime) or not isinstance(started, datetime) or now >= deadline:
        raise HTTPException(status_code=409, detail="The question timer has expired.")

    existing_response = session.exec(
        select(RealtimeQuizResponse)
        .where(RealtimeQuizResponse.session_id == session_id)
        .where(RealtimeQuizResponse.student_uid == student_uid)
        .where(RealtimeQuizResponse.question_index == question_index)
    ).first()
    if existing_response is not None:
        raise HTTPException(status_code=409, detail="An answer was already submitted.")

    quiz = _session_quiz(session, record)
    order = record.question_order
    if question_index >= len(order):
        raise HTTPException(status_code=409, detail="The realtime quiz has ended.")
    source_index = order[question_index]
    question = quiz["questions"][source_index]
    answer = request.answer
    question_type = question.get("type")
    if question_type == "multiple_choice":
        valid = isinstance(answer, str) and answer in question.get("options", [])
    elif question_type == "true_false":
        valid = type(answer) is bool
    elif question_type == "identification":
        valid = isinstance(answer, str) and bool(answer.strip())
    else:
        valid = False
    if not valid:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Answer is invalid for this question.",
        )
    correct_answer = question.get("correct_answer")
    if question_type == "identification":
        correct = (
            isinstance(answer, str)
            and isinstance(correct_answer, str)
            and " ".join(answer.split()).casefold() == " ".join(correct_answer.split()).casefold()
        )
        accepted = question.get("accepted_alternatives", [])
        if isinstance(accepted, list):
            correct = correct or any(
                isinstance(item, str)
                and " ".join(answer.split()).casefold() == " ".join(item.split()).casefold()
                for item in accepted
            )
    else:
        correct = answer == correct_answer
    duration_ms = max(1, int((record.question_timer_seconds or 20) * 1000))
    prior_elapsed_ms = max(0, record.paused_elapsed_ms or 0)
    response_time_ms = max(
        0,
        min(duration_ms, prior_elapsed_ms + max(0, int((now - started).total_seconds() * 1000))),
    )
    score = realtime_question_score(question, response_time_ms, duration_ms) if correct else 0

    response = RealtimeQuizResponse(
        id=str(uuid.uuid4()),
        session_id=session_id,
        student_uid=student_uid,
        question_index=question_index,
        question_id=source_index,
        answer=answer,
        is_correct=correct,
        score_awarded=score,
        response_time_ms=response_time_ms,
        submitted_at=now,
    )
    session.add(response)
    participant.score += score
    participant.correct_count += int(correct)
    participant.response_time_ms += response_time_ms
    session.add(participant)
    record.updated_at = now
    session.add(record)
    try:
        session.commit()
    except IntegrityError:
        session.rollback()
        raise HTTPException(status_code=409, detail="An answer was already submitted.") from None
    return RealtimeAnswerResponse(accepted=True)


def advance_realtime_session(
    session: Session,
    session_id: str,
    teacher_uid: str,
    *,
    automatic: bool = False,
) -> RealtimeSessionResponse:
    record = session.exec(
        select(RealtimeQuizSession).where(RealtimeQuizSession.id == session_id).with_for_update()
    ).first()
    if record is None:
        raise HTTPException(status_code=404, detail="Realtime session not found.")
    _teacher_session(session, session_id, teacher_uid)
    if record.status != "active":
        raise HTTPException(status_code=409, detail="Only an active session can advance.")

    now = utc_now()
    if automatic:
        deadline_at = record.question_deadline
        if not isinstance(deadline_at, datetime) or deadline_at > now:
            return get_realtime_session(session, session_id, teacher_uid=teacher_uid)
        if record.show_correct_answers is True and now < deadline_at + timedelta(seconds=5):
            return get_realtime_session(session, session_id, teacher_uid=teacher_uid)

    next_index = record.current_question_index + 1
    question_order = record.question_order
    is_complete = next_index >= len(question_order)
    timer = record.question_timer_seconds or 20
    deadline = now + timedelta(seconds=timer) if not is_complete else None

    record.current_question_index = next_index
    record.question_started_at = now if not is_complete else None
    record.question_deadline = deadline
    record.paused_elapsed_ms = 0
    record.updated_at = now
    if is_complete:
        record.status = "completed"
        record.completed_at = now
    session.add(record)

    if is_complete:
        lock = session.exec(
            select(RealtimeQuizLock).where(RealtimeQuizLock.quiz_id == record.quiz_id).with_for_update()
        ).first()
        if lock is not None and lock.active_session_id == session_id:
            lock.active_session_id = None
            session.add(lock)

    session.commit()
    return get_realtime_session(session, session_id, teacher_uid=teacher_uid)


def pause_realtime_session(
    session: Session,
    session_id: str,
    teacher_uid: str,
    *,
    resume: bool = False,
) -> RealtimeSessionResponse:
    record = session.exec(
        select(RealtimeQuizSession).where(RealtimeQuizSession.id == session_id).with_for_update()
    ).first()
    if record is None:
        raise HTTPException(status_code=404, detail="Realtime session not found.")
    _teacher_session(session, session_id, teacher_uid)
    expected_status = "paused" if resume else "active"
    if record.status != expected_status:
        raise HTTPException(
            status_code=409,
            detail="The realtime session cannot be paused or resumed in its current state.",
        )
    now = utc_now()
    if resume:
        remaining = record.paused_remaining_seconds
        timer = record.question_timer_seconds or 20
        prior_elapsed_ms = record.paused_elapsed_ms or 0
        if (
            timer <= 0
            or remaining is None or not math.isfinite(remaining)
            or remaining < 0 or remaining > timer
            or prior_elapsed_ms < 0 or prior_elapsed_ms > timer * 1000
        ):
            raise HTTPException(status_code=500, detail="Stored realtime session is invalid.")
        record.status = "active"
        record.question_started_at = now
        record.question_deadline = now + timedelta(seconds=remaining)
        record.paused_elapsed_ms = prior_elapsed_ms
        record.paused_remaining_seconds = None
    else:
        deadline = record.question_deadline
        timer = record.question_timer_seconds or 20
        started = record.question_started_at
        if timer <= 0 or not isinstance(deadline, datetime) or not isinstance(started, datetime):
            raise HTTPException(status_code=500, detail="Stored realtime session is invalid.")
        elapsed_now_ms = max(0, int((now - started).total_seconds() * 1000))
        prior_elapsed_ms = max(0, record.paused_elapsed_ms or 0)
        elapsed_ms = min(timer * 1000, prior_elapsed_ms + elapsed_now_ms)
        remaining = max(0, timer * 1000 - elapsed_ms) / 1000
        record.status = "paused"
        record.paused_remaining_seconds = remaining
        record.paused_elapsed_ms = elapsed_ms
        record.question_deadline = None
    record.updated_at = now
    session.add(record)
    session.commit()
    return get_realtime_session(session, session_id, teacher_uid=teacher_uid)


def close_realtime_session(
    session: Session,
    session_id: str,
    teacher_uid: str,
) -> RealtimeSessionResponse:
    record = session.exec(
        select(RealtimeQuizSession).where(RealtimeQuizSession.id == session_id).with_for_update()
    ).first()
    if record is None:
        raise HTTPException(status_code=404, detail="Realtime session not found.")
    _teacher_session(session, session_id, teacher_uid)
    if record.status in {"completed", "closed"}:
        return get_realtime_session(session, session_id, teacher_uid=teacher_uid)

    now = utc_now()
    record.status = "closed"
    record.closed_at = now
    record.updated_at = now
    session.add(record)

    lock = session.exec(
        select(RealtimeQuizLock).where(RealtimeQuizLock.quiz_id == record.quiz_id).with_for_update()
    ).first()
    if lock is not None and lock.active_session_id == session_id:
        lock.active_session_id = None
        session.add(lock)

    session.commit()
    return get_realtime_session(session, session_id, teacher_uid=teacher_uid)


def get_realtime_session_results(
    session: Session,
    session_id: str,
    *,
    teacher_uid: str | None = None,
    student_uid: str | None = None,
) -> RealtimeSessionResultsResponse:
    session_id = validate_document_id(session_id, "session ID")
    record = session.get(RealtimeQuizSession, session_id)
    if record is None:
        raise HTTPException(status_code=404, detail="Realtime session not found.")
    if teacher_uid:
        _teacher_session(session, session_id, teacher_uid)
    elif student_uid:
        get_realtime_session(session, session_id, student_uid=student_uid)
        participant_check = session.exec(
            select(RealtimeQuizParticipant)
            .where(RealtimeQuizParticipant.session_id == session_id)
            .where(RealtimeQuizParticipant.student_uid == student_uid)
        ).first()
        if participant_check is None:
            raise HTTPException(status_code=403, detail="Join this realtime session first.")
    else:
        raise HTTPException(status_code=403, detail="Realtime session access is required.")
    if record.status not in {"completed", "closed"}:
        raise HTTPException(status_code=409, detail="Final results are not available yet.")

    quiz = _session_quiz(session, record)
    questions = quiz["questions"]
    order = record.question_order or list(range(len(questions)))
    responses = [
        r.model_dump()
        for r in session.exec(
            select(RealtimeQuizResponse).where(RealtimeQuizResponse.session_id == session_id)
        ).all()
    ]
    participant_docs = [
        p.model_dump()
        for p in session.exec(
            select(RealtimeQuizParticipant).where(RealtimeQuizParticipant.session_id == session_id)
        ).all()
    ]
    for doc in participant_docs:
        doc["name"] = doc.get("display_name")
    joined_uids = {item.get("student_uid") for item in participant_docs}
    participants = []
    for item in participant_docs:
        uid = item.get("student_uid")
        if student_uid and uid != student_uid:
            continue
        student_responses = [r for r in responses if r.get("student_uid") == uid]
        by_question = {r.get("question_index"): r for r in student_responses}
        details = []
        for display_index, source_index in enumerate(order):
            question = questions[source_index]
            response = by_question.get(display_index)
            detail = {
                "question_number": display_index + 1,
                "prompt": question.get("prompt"),
                "submitted_answer": response.get("answer") if response else None,
                "is_correct": response.get("is_correct") is True if response else False,
                "unanswered": response is None,
                "points_awarded": response.get("score_awarded", 0) if response else 0,
                "response_time_ms": response.get("response_time_ms", 0) if response else 0,
            }
            if record.show_correct_answers is True:
                detail["correct_answer"] = question.get("correct_answer")
                detail["explanation"] = question.get("explanation")
            details.append(detail)
        answered = len(student_responses)
        correct_count = sum(r.get("is_correct") is True for r in student_responses)
        total_time = sum(max(0, int(r.get("response_time_ms", 0))) for r in student_responses)
        participants.append(RealtimeParticipant(
            student_uid=uid if teacher_uid else None,
            name=item.get("name") or "Student",
            score=item.get("score", 0),
            correct_count=correct_count,
            joined_at=item.get("joined_at"),
            incorrect_count=answered - correct_count,
            unanswered_count=max(0, len(order) - answered),
            question_count=len(order),
            response_time_ms=total_time,
            average_response_time_ms=round(total_time / answered) if answered else 0,
            question_results=details,
        ))
    sorted_participants = sorted(participants, key=lambda p: (-p.score, -p.correct_count, p.average_response_time_ms, p.name.casefold(), p.student_uid or ""))
    previous_score = None
    rank = 0
    ranked = []
    for position, participant in enumerate(sorted_participants, 1):
        if participant.score != previous_score:
            rank = position
            previous_score = participant.score
        ranked.append(participant.model_copy(update={"rank": rank}))
    participants = ranked
    leaderboard = []
    if teacher_uid or record.display_leaderboard is True:
        if teacher_uid:
            leaderboard = [participant.model_copy(update={"question_results": [], "response_time_ms": 0, "average_response_time_ms": 0, "incorrect_count": 0, "unanswered_count": 0}) for participant in participants]
        else:
            leaderboard_source = sorted(_participants(session, session_id), key=lambda p: (-p.score, -p.correct_count, p.name.casefold()))
            previous_score = None
            rank = 0
            for position, participant in enumerate(leaderboard_source, 1):
                if participant.score != previous_score:
                    rank = position
                    previous_score = participant.score
                leaderboard.append(RealtimeParticipant(student_uid=None, name=participant.name, score=participant.score, correct_count=participant.correct_count, joined_at=participant.joined_at, rank=rank))
    summaries = []
    for index, source_index in enumerate(order):
        question = questions[source_index]
        question_responses = [r for r in responses if r.get("question_index") == index and r.get("student_uid") in joined_uids]
        correct_count = sum(r.get("is_correct") is True for r in question_responses)
        summaries.append({"question_number": index + 1, "prompt": question.get("prompt"), "correct_count": correct_count, "incorrect_count": sum(r.get("is_correct") is False for r in question_responses), "unanswered_count": max(0, len(joined_uids) - len(question_responses)), "accuracy": round(correct_count / len(joined_uids) * 100, 2) if joined_uids else 0})
    total_correct = sum(sum(r.get("is_correct") is True for r in responses if r.get("student_uid") in joined_uids and r.get("question_index") == i) for i in range(len(order)))
    class_total_time = sum(max(0, int(r.get("response_time_ms", 0))) for r in responses if r.get("student_uid") in joined_uids)
    class_answered = sum(r.get("student_uid") in joined_uids for r in responses)
    return RealtimeSessionResultsResponse(
        session_id=session_id,
        quiz_id=record.quiz_id,
        title=record.title or "Realtime quiz",
        completed_at=record.completed_at or record.closed_at,
        participants=participants,
        leaderboard=leaderboard,
        leaderboard_visible=record.display_leaderboard is True,
        show_correct_answers=record.show_correct_answers is True,
        class_average_score=round(sum(item.get("score", 0) for item in participant_docs) / len(participant_docs), 2) if participant_docs and teacher_uid else 0,
        class_accuracy=round(total_correct / (len(joined_uids) * len(order)) * 100, 2) if joined_uids and order and teacher_uid else 0,
        average_response_time_ms=round(class_total_time / class_answered) if class_answered and teacher_uid else 0,
        question_summaries=summaries if teacher_uid else [],
    )


def list_realtime_session_history(session: Session, quiz_id: str, teacher_uid: str) -> list[RealtimeSessionHistoryItem]:
    quiz_id = validate_document_id(quiz_id, "quiz ID")
    quiz = session.get(Quiz, quiz_id)
    if quiz is None:
        raise HTTPException(status_code=404, detail="Quiz not found.")
    class_id = quiz.target_class_id or quiz.class_id
    subject_id = quiz.subject_id
    owns_quiz = quiz.teacher_id == teacher_uid
    manages_assignment = (
        require_active_class(session, class_id) is not None
        and require_active_subject(session, subject_id) is not None
        and teacher_can_manage_lesson(session, teacher_uid, class_id, subject_id)
    )
    if not owns_quiz and not manages_assignment:
        raise HTTPException(status_code=404, detail="Quiz not found.")
    sessions = session.exec(
        select(RealtimeQuizSession).where(RealtimeQuizSession.quiz_id == quiz_id)
    ).all()
    items = []
    for record in sessions:
        if record.status not in {"completed", "closed"}:
            continue
        # Session authorization remains authoritative even for quiz managers.
        _teacher_session(session, record.id, teacher_uid)
        items.append(RealtimeSessionHistoryItem(
            session_id=record.id,
            quiz_id=quiz_id,
            title=record.title or quiz.title or "Realtime quiz",
            status=record.status,
            completed_at=record.completed_at or record.closed_at,
            participant_count=record.participants_count,
        ))
    return sorted(items, key=lambda item: item.completed_at or datetime.min.replace(tzinfo=timezone.utc), reverse=True)


def get_recoverable_realtime_session(
    session: Session,
    quiz_id: str,
    teacher_uid: str,
) -> RealtimeSessionResponse:
    quiz_id = validate_document_id(quiz_id, "quiz ID")
    quiz = session.get(Quiz, quiz_id)
    if quiz is None:
        raise HTTPException(status_code=404, detail="Quiz not found.")
    class_id = quiz.target_class_id or quiz.class_id
    subject_id = quiz.subject_id
    if (
        require_active_class(session, class_id) is None
        or require_active_subject(session, subject_id) is None
        or not teacher_can_manage_lesson(session, teacher_uid, class_id, subject_id)
    ):
        raise HTTPException(status_code=403, detail="You are not authorized for this quiz.")

    lock = session.get(RealtimeQuizLock, quiz_id)
    session_id = lock.active_session_id if lock else None
    if not isinstance(session_id, str):
        raise HTTPException(status_code=404, detail="No recoverable Realtime session exists for this quiz.")
    record = _teacher_session(session, session_id, teacher_uid)
    if record.quiz_id != quiz_id or record.status not in {"waiting", "active", "paused"}:
        raise HTTPException(status_code=404, detail="No recoverable Realtime session exists for this quiz.")
    return _session_view(session, record.id, record, teacher_view=True)


def expire_waiting_realtime_session(session: Session, session_id: str, now: datetime) -> bool:
    record = session.exec(
        select(RealtimeQuizSession).where(RealtimeQuizSession.id == session_id).with_for_update()
    ).first()
    if record is None:
        return False
    expiration = record.waiting_expires_at or (
        record.created_at + WAITING_SESSION_TIMEOUT if record.created_at else None
    )
    if record.status != "waiting" or not isinstance(expiration, datetime) or expiration > now:
        return False

    record.status = "closed"
    record.closed_at = now
    record.expiration_reason = "waiting_timeout"
    record.updated_at = now
    session.add(record)

    lock = session.exec(
        select(RealtimeQuizLock).where(RealtimeQuizLock.quiz_id == record.quiz_id).with_for_update()
    ).first()
    if lock is not None and lock.active_session_id == session_id:
        lock.active_session_id = None
        session.add(lock)

    session.commit()
    return True


# Sessions that keep failing to expire/advance are retried with a growing
# delay instead of on every 1 s sweep.
realtime_backoff = FailureBackoff(base_delay=10.0, max_delay=600.0)


def _record_realtime_failure(session_id: str, action: str, exc: Exception | None) -> None:
    count, delay = realtime_backoff.record_failure(session_id)
    if count == 1 and exc is not None:
        logger.exception(
            "Failed to %s realtime quiz session %s; retrying in %ds.",
            action,
            session_id,
            delay,
        )
    else:
        logger.warning(
            "Realtime quiz session %s failed to %s (%d failures%s); retrying in %ds.",
            session_id,
            action,
            count,
            f", HTTP {exc.status_code}" if isinstance(exc, HTTPException) else "",
            delay,
        )


def run_realtime_expiry_sweep(session: Session, batch_size: int = 100) -> int:
    now = utc_now()
    blocked = realtime_backoff.blocked_keys()
    waiting_statement = (
        select(RealtimeQuizSession)
        .where(RealtimeQuizSession.status == "waiting")
        .where(RealtimeQuizSession.waiting_expires_at <= now)
        .order_by(RealtimeQuizSession.waiting_expires_at)
        .limit(batch_size)
    )
    if blocked:
        waiting_statement = waiting_statement.where(
            RealtimeQuizSession.id.notin_(blocked)
        )
    waiting_candidates = session.exec(waiting_statement).all()
    changed = 0
    for candidate in waiting_candidates:
        session_id = candidate.id
        try:
            if expire_waiting_realtime_session(session, session_id, now):
                changed += 1
            realtime_backoff.record_success(session_id)
        except HTTPException as exc:
            if exc.status_code == status.HTTP_409_CONFLICT:
                realtime_backoff.record_success(session_id)
                continue
            _record_realtime_failure(session_id, "expire", exc)
        except Exception as exc:
            session.rollback()
            _record_realtime_failure(session_id, "expire", exc)

    active_statement = (
        select(RealtimeQuizSession)
        .where(RealtimeQuizSession.status == "active")
        .where(RealtimeQuizSession.question_deadline <= now)
        .where(RealtimeQuizSession.auto_advance == True)  # noqa: E712
        .order_by(RealtimeQuizSession.question_deadline)
        .limit(batch_size)
    )
    if blocked:
        active_statement = active_statement.where(
            RealtimeQuizSession.id.notin_(blocked)
        )
    candidates = session.exec(active_statement).all()
    for candidate in candidates:
        session_id = candidate.id
        try:
            current_question_index = candidate.current_question_index
            result = advance_realtime_session(
                session,
                session_id,
                candidate.teacher_uid,
                automatic=True,
            )
            if result.current_question_index != current_question_index:
                changed += 1
            realtime_backoff.record_success(session_id)
        except HTTPException as exc:
            if exc.status_code == status.HTTP_409_CONFLICT:
                realtime_backoff.record_success(session_id)
                continue
            _record_realtime_failure(session_id, "advance", exc)
        except Exception as exc:
            session.rollback()
            _record_realtime_failure(session_id, "advance", exc)
    return changed
