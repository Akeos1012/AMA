import logging
import math
import random
from datetime import datetime, timedelta, timezone
from hashlib import sha256
from typing import Any

from fastapi import HTTPException, status
from firebase_admin import firestore
from google.api_core.exceptions import AlreadyExists
from google.cloud.firestore_v1 import FieldFilter, SERVER_TIMESTAMP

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
from app.services.student_quiz_service import (
    _active_student_class_ids,
    _student_can_access_quiz,
    utc_now,
)
from app.validation.lesson_validation import validate_document_id


QUIZ_COLLECTION = "quizzes"
SESSION_COLLECTION = "realtime_quiz_sessions"
ROOM_CODE_COLLECTION = "realtime_quiz_room_codes"
SESSION_LOCK_COLLECTION = "realtime_quiz_locks"
PARTICIPANT_COLLECTION = "realtime_quiz_participants"
RESPONSE_COLLECTION = "realtime_quiz_responses"
USER_COLLECTION = "users"
ROOM_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
WAITING_SESSION_TIMEOUT = timedelta(minutes=30)
logger = logging.getLogger("app.services.realtime_quiz_service")


def _session_reference(database: Any, session_id: str):
    return database.collection(SESSION_COLLECTION).document(session_id)


def _session_lock_reference(database: Any, quiz_id: str):
    return database.collection(SESSION_LOCK_COLLECTION).document(quiz_id)


def _participant_reference(database: Any, session_id: str, student_uid: str):
    participant_id = sha256(f"{session_id}:{student_uid}".encode("utf-8")).hexdigest()
    return database.collection(PARTICIPANT_COLLECTION).document(participant_id)


def _response_reference(
    database: Any,
    session_id: str,
    student_uid: str,
    question_index: int,
):
    response_id = sha256(
        f"{session_id}:{student_uid}:{question_index}".encode("utf-8")
    ).hexdigest()
    return database.collection(RESPONSE_COLLECTION).document(response_id)


def _session_quiz(database: Any, session: dict[str, Any]) -> dict[str, Any]:
    quiz_id = session.get("quiz_id")
    if not isinstance(quiz_id, str):
        raise HTTPException(status_code=500, detail="Stored realtime session is invalid.")
    snapshot = database.collection(QUIZ_COLLECTION).document(quiz_id).get()
    if not snapshot.exists:
        raise HTTPException(status_code=404, detail="Quiz session not found.")
    quiz = snapshot.to_dict() or {}
    questions = quiz.get("questions")
    if not isinstance(questions, list) or not questions or any(
        not isinstance(question, dict) or question.get("type") == "essay"
        for question in questions
    ):
        raise HTTPException(status_code=500, detail="Stored realtime quiz is invalid.")
    return quiz


def _teacher_session(
    database: Any,
    session_id: str,
    teacher_uid: str,
) -> tuple[Any, dict[str, Any]]:
    session_id = validate_document_id(session_id, "session ID")
    session_ref = _session_reference(database, session_id)
    snapshot = session_ref.get()
    if not snapshot.exists:
        raise HTTPException(status_code=404, detail="Realtime session not found.")
    session = snapshot.to_dict() or {}
    class_id = session.get("class_id")
    subject_id = session.get("subject_id")
    if (
        not isinstance(class_id, str)
        or not isinstance(subject_id, str)
        or require_active_class(database, class_id) is None
        or require_active_subject(database, subject_id) is None
        or not teacher_can_manage_lesson(database, teacher_uid, class_id, subject_id)
    ):
        raise HTTPException(status_code=403, detail="You are not authorized for this session.")
    return session_ref, session


def _random_room_code() -> str:
    return "".join(random.SystemRandom().choice(ROOM_ALPHABET) for _ in range(6))


def create_realtime_session(
    database: Any,
    quiz_id: str,
    teacher_uid: str,
) -> RealtimeSessionResponse:
    quiz_id = validate_document_id(quiz_id, "quiz ID")
    quiz_ref = database.collection(QUIZ_COLLECTION).document(quiz_id)
    quiz_snapshot = quiz_ref.get()
    if not quiz_snapshot.exists:
        raise HTTPException(status_code=404, detail="Quiz draft not found.")
    quiz = quiz_snapshot.to_dict() or {}
    if quiz.get("teacher_id") != teacher_uid or quiz.get("status") != "draft":
        raise HTTPException(status_code=404, detail="Quiz draft not found.")
    if quiz.get("delivery_mode") != "realtime":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Only Realtime quizzes can be hosted as live sessions.",
        )
    questions = quiz.get("questions")
    if not isinstance(questions, list) or not questions:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Add questions before hosting a Realtime quiz.",
        )
    if any(not isinstance(question, dict) or question.get("type") == "essay" for question in questions):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Realtime quizzes cannot include essay questions.",
        )

    class_id = quiz.get("target_class_id") or quiz.get("class_id")
    subject_id = quiz.get("subject_id")
    if (
        not isinstance(class_id, str)
        or not isinstance(subject_id, str)
        or require_active_class(database, class_id) is None
        or require_active_subject(database, subject_id) is None
        or not teacher_can_manage_lesson(database, teacher_uid, class_id, subject_id)
    ):
        raise HTTPException(status_code=403, detail="You are not authorized to host this quiz.")
    if not has_active_assignment(database, class_id, subject_id):
        raise HTTPException(status_code=403, detail="This class is not assigned to the quiz subject.")
    class_data = require_active_class(database, class_id) or {}
    timer = quiz.get("question_timer_seconds", 20)
    max_participants = quiz.get("max_participants")
    if type(timer) is not int or timer < 5 or timer > 300:
        raise HTTPException(status_code=500, detail="Stored realtime settings are invalid.")
    if max_participants is not None and (
        type(max_participants) is not int or max_participants < 1
    ):
        raise HTTPException(status_code=500, detail="Stored realtime settings are invalid.")

    question_order = list(range(len(questions)))
    if quiz.get("randomize_questions") is True:
        random.SystemRandom().shuffle(question_order)
    answer_orders: dict[str, list[str]] = {}
    if quiz.get("randomize_answers") is True:
        for index, question in enumerate(questions):
            options = question.get("options")
            if question.get("type") == "multiple_choice" and isinstance(options, list):
                shuffled = list(options)
                random.SystemRandom().shuffle(shuffled)
                answer_orders[str(index)] = shuffled

    session_ref = database.collection(SESSION_COLLECTION).document()
    lock_ref = _session_lock_reference(database, quiz_id)
    for _ in range(10):
        room_code = _random_room_code()
        room_ref = database.collection(ROOM_CODE_COLLECTION).document(room_code)

        @firestore.transactional
        def reserve_session(transaction):
            current_quiz_snapshot = quiz_ref.get(transaction=transaction)
            lock_snapshot = lock_ref.get(transaction=transaction)
            room_snapshot = room_ref.get(transaction=transaction)
            if not current_quiz_snapshot.exists:
                raise HTTPException(status_code=404, detail="Quiz draft not found.")
            current_quiz = current_quiz_snapshot.to_dict() or {}
            if (
                current_quiz.get("teacher_id") != teacher_uid
                or current_quiz.get("status") != "draft"
                or current_quiz.get("delivery_mode") != "realtime"
            ):
                raise HTTPException(status_code=404, detail="Quiz draft not found.")
            lock = lock_snapshot.to_dict() or {}
            if lock.get("active_session_id"):
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="A live session is already active for this quiz.",
                )
            if room_snapshot.exists:
                return False
            now = utc_now()
            transaction.create(
                session_ref,
                {
                    "quiz_id": quiz_id,
                    "teacher_uid": teacher_uid,
                    "class_id": class_id,
                    "subject_id": subject_id,
                    "grade_level": class_data.get("grade_level"),
                    "section": class_data.get("section"),
                    "room_code": room_code,
                    "title": quiz.get("title"),
                    "status": "waiting",
                    "created_at": SERVER_TIMESTAMP,
                    "waiting_expires_at": now + WAITING_SESSION_TIMEOUT,
                    "updated_at": SERVER_TIMESTAMP,
                    "participants_count": 0,
                    "current_question_index": -1,
                    "question_order": question_order,
                    "answer_orders": answer_orders,
                    "question_started_at": None,
                    "question_deadline": None,
                    "paused_remaining_seconds": None,
                    "question_timer_seconds": timer,
                    "max_participants": max_participants,
                    "allow_late_joining": quiz.get("allow_late_joining") is True,
                    "display_leaderboard": quiz.get("display_leaderboard") is True,
                    "show_correct_answers": quiz.get("show_correct_answers") is True,
                    "auto_advance": quiz.get("auto_advance") is True,
                },
            )
            transaction.create(
                room_ref,
                {"session_id": session_ref.id, "created_at": SERVER_TIMESTAMP},
            )
            lock_data = {
                "quiz_id": quiz_id,
                "active_session_id": session_ref.id,
                "updated_at": SERVER_TIMESTAMP,
            }
            if lock_snapshot.exists:
                transaction.update(lock_ref, lock_data)
            else:
                transaction.create(lock_ref, lock_data)
            transaction.update(quiz_ref, {"updated_at": SERVER_TIMESTAMP})
            return True

        try:
            if reserve_session(database.transaction()):
                return get_realtime_session(
                    database,
                    session_ref.id,
                    teacher_uid=teacher_uid,
                )
        except AlreadyExists:
            continue
    raise HTTPException(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        detail="Unable to reserve a unique room code. Please try again.",
    )


def join_realtime_session(
    database: Any,
    room_code: str,
    student_uid: str,
) -> RealtimeSessionResponse:
    normalized_code = room_code.strip().upper()
    if len(normalized_code) != 6 or any(char not in ROOM_ALPHABET for char in normalized_code):
        raise HTTPException(status_code=404, detail="Realtime room not found.")
    room_snapshot = database.collection(ROOM_CODE_COLLECTION).document(normalized_code).get()
    if not room_snapshot.exists:
        raise HTTPException(status_code=404, detail="Realtime room not found.")
    session_id = (room_snapshot.to_dict() or {}).get("session_id")
    if not isinstance(session_id, str):
        raise HTTPException(status_code=404, detail="Realtime room not found.")
    session_ref = _session_reference(database, session_id)
    session_snapshot = session_ref.get()
    if not session_snapshot.exists:
        raise HTTPException(status_code=404, detail="Realtime room not found.")
    session = session_snapshot.to_dict() or {}
    quiz = _session_quiz(database, session)
    participant_ref = _participant_reference(database, session_id, student_uid)
    profile_snapshot = database.collection(USER_COLLECTION).document(student_uid).get()
    profile = profile_snapshot.to_dict() or {}
    student_name = profile.get("name") or profile.get("display_name") or student_uid
    if not isinstance(student_name, str):
        student_name = student_uid
    active_classes = _active_student_class_ids(database, student_uid)
    if (
        session.get("class_id") not in active_classes
        or not _student_can_access_quiz(
            database,
            student_uid,
            quiz,
            active_class_ids=active_classes,
            require_published=False,
        )
    ):
        raise HTTPException(status_code=403, detail="This room is not assigned to your class.")

    @firestore.transactional
    def join(transaction):
        session_snapshot = session_ref.get(transaction=transaction)
        participant_snapshot = participant_ref.get(transaction=transaction)
        if not session_snapshot.exists:
            raise HTTPException(status_code=404, detail="Realtime room not found.")
        current = session_snapshot.to_dict() or {}
        if current.get("status") not in {"waiting", "active"}:
            raise HTTPException(status_code=409, detail="This realtime session is closed.")
        if (
            current.get("status") == "active"
            and current.get("allow_late_joining") is not True
            and not participant_snapshot.exists
        ):
            raise HTTPException(status_code=409, detail="This realtime quiz has already started.")
        if not participant_snapshot.exists:
            cap = current.get("max_participants")
            count = current.get("participants_count", 0)
            if type(count) is not int or (cap is not None and count >= cap):
                raise HTTPException(status_code=409, detail="This realtime room is full.")
            participant_data = {
                "session_id": session_id,
                "student_uid": student_uid,
                "name": student_name,
                "score": 0,
                "correct_count": 0,
                "response_time_ms": 0,
                "joined_at": SERVER_TIMESTAMP,
            }
            transaction.create(participant_ref, participant_data)
            transaction.update(
                session_ref,
                {
                    "participants_count": count + 1,
                    "updated_at": SERVER_TIMESTAMP,
                },
            )

    join(database.transaction())
    return get_realtime_session(database, session_id, student_uid=student_uid)


def _participants(database: Any, session_id: str) -> list[RealtimeParticipant]:
    snapshots = (
        database.collection(PARTICIPANT_COLLECTION)
        .where(filter=FieldFilter("session_id", "==", session_id))
        .stream()
    )
    participants = []
    for snapshot in snapshots:
        data = snapshot.to_dict() or {}
        participants.append(
            RealtimeParticipant(
                student_uid=data.get("student_uid"),
                name=data.get("name") or data.get("student_uid"),
                score=data.get("score", 0),
                correct_count=data.get("correct_count", 0),
                joined_at=data.get("joined_at"),
            )
        )
    return participants


def _session_view(
    database: Any,
    session_id: str,
    session: dict[str, Any],
    *,
    teacher_view: bool,
    student_uid: str | None = None,
) -> RealtimeSessionResponse:
    quiz = _session_quiz(database, session)
    questions = quiz["questions"]
    question_order = session.get("question_order")
    if (
        not isinstance(question_order, list)
        or len(question_order) != len(questions)
        or any(type(index) is not int or index < 0 or index >= len(questions) for index in question_order)
    ):
        raise HTTPException(status_code=500, detail="Stored realtime session is invalid.")
    participants = _participants(database, session_id)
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
    question_index = session.get("current_question_index", -1)
    current_question = None
    correct_answer = None
    answer_revealed = False
    submissions_received = 0
    correct_responses = 0
    incorrect_responses = 0
    student_has_submitted = False
    student_submitted_answer = None
    if type(question_index) is int and 0 <= question_index < len(question_order):
        source_index = question_order[question_index]
        question = questions[source_index]
        options = question.get("options")
        if question.get("type") == "multiple_choice":
            orders = session.get("answer_orders", {})
            if isinstance(orders, dict) and isinstance(orders.get(str(source_index)), list):
                options = orders[str(source_index)]
        current_question = {
            "id": source_index,
            "type": question.get("type"),
            "prompt": question.get("prompt"),
            **({"options": options} if question.get("type") == "multiple_choice" else {}),
        }
        responses = (
            database.collection(RESPONSE_COLLECTION)
            .where(filter=FieldFilter("session_id", "==", session_id))
            .stream()
        )
        current_responses = [
            response.to_dict() or {}
            for response in responses
            if (response.to_dict() or {}).get("question_index") == question_index
        ]
        submissions_received = len(current_responses)
        correct_responses = sum(response.get("is_correct") is True for response in current_responses)
        incorrect_responses = submissions_received - correct_responses
        deadline = session.get("question_deadline")
        answer_revealed = (
            session.get("show_correct_answers") is True
            and isinstance(deadline, datetime)
            and deadline <= utc_now()
        )
        if answer_revealed:
            correct_answer = question.get("correct_answer")
        if not teacher_view and not answer_revealed:
            correct_responses = 0
            incorrect_responses = 0
        if not teacher_view and isinstance(student_uid, str):
            student_response = _response_reference(
                database, session_id, student_uid, question_index
            ).get()
            if student_response.exists:
                student_data = student_response.to_dict() or {}
                student_has_submitted = True
                student_submitted_answer = student_data.get("answer")

    return RealtimeSessionResponse(
        session_id=session_id,
        quiz_id=session.get("quiz_id"),
        title=session.get("title") or _session_quiz(database, session).get("title", "Quiz"),
        room_code=session.get("room_code") if teacher_view else None,
        status=session.get("status"),
        participant_count=session.get("participants_count", len(participants)),
        participants=participants if teacher_view else [],
        current_question_index=question_index,
        question_count=len(questions),
        question_started_at=session.get("question_started_at"),
        question_deadline=session.get("question_deadline"),
        current_question=current_question,
        submissions_received=submissions_received,
        correct_responses=correct_responses,
        incorrect_responses=incorrect_responses,
        leaderboard=(leaderboard if teacher_view else [participant.model_copy(update={"student_uid": None}) for participant in leaderboard]) if (teacher_view or session.get("display_leaderboard")) else [],
        show_correct_answers=session.get("show_correct_answers") is True,
        display_leaderboard=session.get("display_leaderboard") is True,
        correct_answer=correct_answer,
        answer_revealed=answer_revealed,
        student_has_submitted=student_has_submitted,
        student_submitted_answer=student_submitted_answer,
    )


def get_realtime_session(
    database: Any,
    session_id: str,
    *,
    teacher_uid: str | None = None,
    student_uid: str | None = None,
) -> RealtimeSessionResponse:
    session_id = validate_document_id(session_id, "session ID")
    session_ref = _session_reference(database, session_id)
    snapshot = session_ref.get()
    if not snapshot.exists:
        raise HTTPException(status_code=404, detail="Realtime session not found.")
    session = snapshot.to_dict() or {}
    teacher_view = isinstance(teacher_uid, str)
    if teacher_view:
        _teacher_session(database, session_id, teacher_uid)
    else:
        if not isinstance(student_uid, str):
            raise HTTPException(status_code=403, detail="Realtime session access is required.")
        participant = _participant_reference(database, session_id, student_uid).get()
        if not participant.exists:
            raise HTTPException(status_code=403, detail="Join this realtime session first.")
        quiz = _session_quiz(database, session)
        active_classes = _active_student_class_ids(database, student_uid)
        if (
            session.get("class_id") not in active_classes
            or not _student_can_access_quiz(
                database,
                student_uid,
                quiz,
                active_class_ids=active_classes,
                require_published=False,
            )
        ):
            raise HTTPException(status_code=403, detail="Realtime session access was revoked.")
    return _session_view(
        database,
        session_id,
        session,
        teacher_view=teacher_view,
        student_uid=student_uid,
    )


def start_realtime_session(
    database: Any,
    session_id: str,
    teacher_uid: str,
) -> RealtimeSessionResponse:
    session_ref, session = _teacher_session(database, session_id, teacher_uid)
    if session.get("status") != "waiting":
        raise HTTPException(status_code=409, detail="Only a waiting session can be started.")
    question_order = session["question_order"]
    now = utc_now()
    timer = session.get("question_timer_seconds", 20)
    deadline = now + timedelta(seconds=timer)

    @firestore.transactional
    def start(transaction):
        snapshot = session_ref.get(transaction=transaction)
        if not snapshot.exists or (snapshot.to_dict() or {}).get("status") != "waiting":
            raise HTTPException(status_code=409, detail="Only a waiting session can be started.")
        transaction.update(
            session_ref,
            {
                "status": "active",
                "current_question_index": 0,
                "question_started_at": now,
                "question_deadline": deadline,
                "paused_elapsed_ms": 0,
                "updated_at": SERVER_TIMESTAMP,
            },
        )
        return True

    start(database.transaction())
    return get_realtime_session(database, session_ref.id, teacher_uid=teacher_uid)


def submit_realtime_answer(
    database: Any,
    session_id: str,
    student_uid: str,
    request: RealtimeAnswerRequest,
) -> RealtimeAnswerResponse:
    session_id = validate_document_id(session_id, "session ID")
    get_realtime_session(database, session_id, student_uid=student_uid)
    session_ref = _session_reference(database, session_id)
    session_snapshot = session_ref.get()
    if not session_snapshot.exists:
        raise HTTPException(status_code=404, detail="Realtime session not found.")
    session = session_snapshot.to_dict() or {}
    question_index = session.get("current_question_index")
    if type(question_index) is not int or question_index < 0:
        raise HTTPException(status_code=409, detail="The realtime quiz has not started.")
    participant_ref = _participant_reference(database, session_id, student_uid)
    response_ref = _response_reference(database, session_id, student_uid, question_index)

    @firestore.transactional
    def save_answer(transaction):
        current_session_snapshot = session_ref.get(transaction=transaction)
        participant_snapshot = participant_ref.get(transaction=transaction)
        response_snapshot = response_ref.get(transaction=transaction)
        if not current_session_snapshot.exists or not participant_snapshot.exists:
            raise HTTPException(status_code=403, detail="Join this realtime session first.")
        current_session = current_session_snapshot.to_dict() or {}
        participant = participant_snapshot.to_dict() or {}
        if current_session.get("status") != "active":
            raise HTTPException(status_code=409, detail="The question is not accepting answers.")
        current_index = current_session.get("current_question_index")
        if current_index != question_index:
            raise HTTPException(status_code=409, detail="The question has changed.")
        deadline = current_session.get("question_deadline")
        started = current_session.get("question_started_at")
        now = utc_now()
        if (
            not isinstance(deadline, datetime)
            or not isinstance(started, datetime)
            or now >= deadline
        ):
            raise HTTPException(status_code=409, detail="The question timer has expired.")
        if response_snapshot.exists:
            raise HTTPException(status_code=409, detail="An answer was already submitted.")
        quiz = _session_quiz(database, current_session)
        order = current_session.get("question_order", [])
        if current_index >= len(order):
            raise HTTPException(status_code=409, detail="The realtime quiz has ended.")
        source_index = order[current_index]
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
                and " ".join(answer.split()).casefold()
                == " ".join(correct_answer.split()).casefold()
            )
            accepted = question.get("accepted_alternatives", [])
            if isinstance(accepted, list):
                correct = correct or any(
                    isinstance(item, str)
                    and " ".join(answer.split()).casefold()
                    == " ".join(item.split()).casefold()
                    for item in accepted
                )
        else:
            correct = answer == correct_answer
        duration_ms = max(1, int(current_session.get("question_timer_seconds", 20) * 1000))
        prior_elapsed_ms = current_session.get("paused_elapsed_ms", 0)
        if type(prior_elapsed_ms) is not int or prior_elapsed_ms < 0:
            prior_elapsed_ms = 0
        response_time_ms = max(
            0,
            min(duration_ms, prior_elapsed_ms + max(0, int((now - started).total_seconds() * 1000))),
        )
        score = (
            math.floor(1000 * (1 - response_time_ms / duration_ms))
            if correct
            else 0
        )
        transaction.create(
            response_ref,
            {
                "session_id": session_id,
                "student_uid": student_uid,
                "question_index": current_index,
                "question_id": source_index,
                "answer": answer,
                "is_correct": correct,
                "score_awarded": score,
                "response_time_ms": response_time_ms,
                "submitted_at": SERVER_TIMESTAMP,
            },
        )
        transaction.update(
            participant_ref,
            {
                "score": participant.get("score", 0) + score,
                "correct_count": participant.get("correct_count", 0) + int(correct),
                "response_time_ms": participant.get("response_time_ms", 0)
                + response_time_ms,
                "updated_at": SERVER_TIMESTAMP,
            },
        )
        transaction.update(session_ref, {"updated_at": SERVER_TIMESTAMP})
        return score

    try:
        awarded = save_answer(database.transaction())
    except AlreadyExists:
        raise HTTPException(status_code=409, detail="An answer was already submitted.") from None
    return RealtimeAnswerResponse(accepted=True)


def advance_realtime_session(
    database: Any,
    session_id: str,
    teacher_uid: str,
    *,
    automatic: bool = False,
) -> RealtimeSessionResponse:
    session_ref, session = _teacher_session(database, session_id, teacher_uid)
    if session.get("status") != "active":
        raise HTTPException(status_code=409, detail="Only an active session can advance.")
    quiz = _session_quiz(database, session)
    now = utc_now()
    if automatic:
        deadline_at = session.get("question_deadline")
        if not isinstance(deadline_at, datetime) or deadline_at > now:
            return get_realtime_session(database, session_id, teacher_uid=teacher_uid)
        if (
            session.get("show_correct_answers") is True
            and now < deadline_at + timedelta(seconds=5)
        ):
            return get_realtime_session(database, session_id, teacher_uid=teacher_uid)
    expected_question_index = session.get("current_question_index", -1)
    if type(expected_question_index) is not int:
        raise HTTPException(status_code=500, detail="Stored realtime session is invalid.")
    next_index = expected_question_index + 1
    question_order = session.get("question_order", [])
    is_complete = next_index >= len(question_order)
    timer = session.get("question_timer_seconds", 20)
    deadline = now + timedelta(seconds=timer) if not is_complete else None
    lock_ref = _session_lock_reference(database, session["quiz_id"])
    room_ref = database.collection(ROOM_CODE_COLLECTION).document(
        session.get("room_code", "")
    )

    @firestore.transactional
    def advance(transaction):
        snapshot = session_ref.get(transaction=transaction)
        lock_snapshot = lock_ref.get(transaction=transaction) if is_complete else None
        current = snapshot.to_dict() or {} if snapshot.exists else {}
        if not snapshot.exists or current.get("status") != "active":
            raise HTTPException(status_code=409, detail="Only an active session can advance.")
        if current.get("current_question_index", -1) != expected_question_index:
            if automatic:
                return False
            raise HTTPException(
                status_code=409,
                detail="The question has already advanced.",
            )
        if automatic:
            current_deadline = current.get("question_deadline")
            if not isinstance(current_deadline, datetime) or current_deadline > utc_now():
                return False
            if (
                current.get("show_correct_answers") is True
                and utc_now() < current_deadline + timedelta(seconds=5)
            ):
                return False
        changes = {
            "current_question_index": next_index,
            "question_started_at": now if not is_complete else None,
            "question_deadline": deadline,
            "paused_elapsed_ms": 0,
            "updated_at": SERVER_TIMESTAMP,
        }
        if is_complete:
            changes.update({"status": "completed", "completed_at": SERVER_TIMESTAMP})
        transaction.update(session_ref, changes)
        if is_complete:
            if lock_snapshot and lock_snapshot.exists:
                transaction.update(
                    lock_ref,
                    {"active_session_id": None, "updated_at": SERVER_TIMESTAMP},
                )
            transaction.delete(room_ref)
        return True

    advanced = advance(database.transaction())
    if automatic and not advanced:
        return get_realtime_session(database, session_ref.id, teacher_uid=teacher_uid)
    return get_realtime_session(database, session_ref.id, teacher_uid=teacher_uid)


def pause_realtime_session(
    database: Any,
    session_id: str,
    teacher_uid: str,
    *,
    resume: bool = False,
) -> RealtimeSessionResponse:
    session_ref, session = _teacher_session(database, session_id, teacher_uid)
    expected_status = "paused" if resume else "active"
    if session.get("status") != expected_status:
        raise HTTPException(
            status_code=409,
            detail="The realtime session cannot be paused or resumed in its current state.",
        )
    now = utc_now()
    if resume:
        remaining = session.get("paused_remaining_seconds")
        timer = session.get("question_timer_seconds", 20)
        prior_elapsed_ms = session.get("paused_elapsed_ms", 0)
        if (
            type(timer) is not int or timer <= 0
            or type(remaining) not in {int, float} or not math.isfinite(remaining)
            or remaining < 0 or remaining > timer
            or type(prior_elapsed_ms) is not int or prior_elapsed_ms < 0
            or prior_elapsed_ms > timer * 1000
        ):
            raise HTTPException(status_code=500, detail="Stored realtime session is invalid.")
        changes = {
            "status": "active",
            "question_started_at": now,
            "question_deadline": now + timedelta(seconds=remaining),
            "paused_elapsed_ms": prior_elapsed_ms,
            "paused_remaining_seconds": None,
            "updated_at": SERVER_TIMESTAMP,
        }
    else:
        deadline = session.get("question_deadline")
        timer = session.get("question_timer_seconds", 20)
        started = session.get("question_started_at")
        if type(timer) is not int or timer <= 0 or not isinstance(deadline, datetime) or not isinstance(started, datetime):
            raise HTTPException(status_code=500, detail="Stored realtime session is invalid.")
        elapsed_now_ms = max(0, int((now - started).total_seconds() * 1000))
        prior_elapsed_ms = session.get("paused_elapsed_ms", 0)
        if type(prior_elapsed_ms) is not int or prior_elapsed_ms < 0:
            prior_elapsed_ms = 0
        elapsed_ms = min(timer * 1000, prior_elapsed_ms + elapsed_now_ms)
        remaining = max(0, timer * 1000 - elapsed_ms) / 1000
        changes = {
            "status": "paused",
            "paused_remaining_seconds": remaining,
            "paused_elapsed_ms": elapsed_ms,
            "question_deadline": None,
            "updated_at": SERVER_TIMESTAMP,
        }

    @firestore.transactional
    def update_status(transaction):
        snapshot = session_ref.get(transaction=transaction)
        current = snapshot.to_dict() or {} if snapshot.exists else {}
        if (
            not snapshot.exists
            or current.get("status") != expected_status
            or current.get("current_question_index") != session.get("current_question_index")
            or current.get("question_started_at") != session.get("question_started_at")
            or current.get("question_deadline") != session.get("question_deadline")
        ):
            raise HTTPException(status_code=409, detail="The realtime session state changed.")
        transaction.update(session_ref, changes)

    update_status(database.transaction())
    return get_realtime_session(database, session_ref.id, teacher_uid=teacher_uid)


def close_realtime_session(
    database: Any,
    session_id: str,
    teacher_uid: str,
) -> RealtimeSessionResponse:
    session_ref, session = _teacher_session(database, session_id, teacher_uid)
    if session.get("status") in {"completed", "closed"}:
        return get_realtime_session(database, session_ref.id, teacher_uid=teacher_uid)
    lock_ref = _session_lock_reference(database, session["quiz_id"])
    room_ref = database.collection(ROOM_CODE_COLLECTION).document(
        session.get("room_code", "")
    )

    @firestore.transactional
    def close(transaction):
        snapshot = session_ref.get(transaction=transaction)
        lock_snapshot = lock_ref.get(transaction=transaction)
        if not snapshot.exists:
            raise HTTPException(status_code=404, detail="Realtime session not found.")
        transaction.update(
            session_ref,
            {
                "status": "closed",
                "closed_at": SERVER_TIMESTAMP,
                "updated_at": SERVER_TIMESTAMP,
            },
        )
        if lock_snapshot.exists and (lock_snapshot.to_dict() or {}).get("active_session_id") == session_ref.id:
            transaction.update(
                lock_ref,
                {"active_session_id": None, "updated_at": SERVER_TIMESTAMP},
            )
        transaction.delete(room_ref)

    close(database.transaction())
    return get_realtime_session(database, session_ref.id, teacher_uid=teacher_uid)


def get_realtime_session_results(
    database: Any,
    session_id: str,
    *,
    teacher_uid: str | None = None,
    student_uid: str | None = None,
) -> RealtimeSessionResultsResponse:
    session_id = validate_document_id(session_id, "session ID")
    session_ref = _session_reference(database, session_id)
    snapshot = session_ref.get()
    if not snapshot.exists:
        raise HTTPException(status_code=404, detail="Realtime session not found.")
    session = snapshot.to_dict() or {}
    if teacher_uid:
        _teacher_session(database, session_id, teacher_uid)
    elif student_uid:
        get_realtime_session(database, session_id, student_uid=student_uid)
        participant = _participant_reference(database, session_id, student_uid).get()
        if not participant.exists:
            raise HTTPException(status_code=403, detail="Join this realtime session first.")
    else:
        raise HTTPException(status_code=403, detail="Realtime session access is required.")
    if session.get("status") not in {"completed", "closed"}:
        raise HTTPException(status_code=409, detail="Final results are not available yet.")
    quiz = _session_quiz(database, session)
    questions = quiz["questions"]
    order = session.get("question_order", list(range(len(questions))))
    responses = [
        response.to_dict() or {}
        for response in database.collection(RESPONSE_COLLECTION).where(
            filter=FieldFilter("session_id", "==", session_id)
        ).stream()
    ]
    participant_docs = [
        snapshot.to_dict() or {}
        for snapshot in database.collection(PARTICIPANT_COLLECTION).where(
            filter=FieldFilter("session_id", "==", session_id)
        ).stream()
    ]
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
            if session.get("show_correct_answers") is True:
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
    # Score is the primary ranking metric; ties share competition rank (1, 1, 3).
    sorted_participants = sorted(participants, key=lambda p: (-p.score, -p.correct_count, p.average_response_time_ms, p.name.casefold(), p.student_uid))
    previous_score = None
    rank = 0
    ranked = []
    for position, participant in enumerate(sorted_participants, 1):
        if participant.score != previous_score:
            rank = position
            previous_score = participant.score
        ranked.append(participant.model_copy(update={"rank": rank}))
    participants = ranked
    # Private answer and response-time details are never included for other students.
    leaderboard = []
    if teacher_uid or session.get("display_leaderboard") is True:
        if teacher_uid:
            leaderboard = [participant.model_copy(update={"question_results": [], "response_time_ms": 0, "average_response_time_ms": 0, "incorrect_count": 0, "unanswered_count": 0}) for participant in participants]
        else:
            leaderboard_source = sorted(_participants(database, session_id), key=lambda p: (-p.score, -p.correct_count, p.name.casefold()))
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
        quiz_id=session.get("quiz_id"),
        title=session.get("title") or "Realtime quiz",
        completed_at=session.get("completed_at") or session.get("closed_at"),
        participants=participants,
        leaderboard=leaderboard,
        leaderboard_visible=session.get("display_leaderboard") is True,
        show_correct_answers=session.get("show_correct_answers") is True,
        class_average_score=round(sum(item.get("score", 0) for item in participant_docs) / len(participant_docs), 2) if participant_docs and teacher_uid else 0,
        class_accuracy=round(total_correct / (len(joined_uids) * len(order)) * 100, 2) if joined_uids and order and teacher_uid else 0,
        average_response_time_ms=round(class_total_time / class_answered) if class_answered and teacher_uid else 0,
        question_summaries=summaries if teacher_uid else [],
        # The list remains individual-only for students; leaderboard is intentionally summary-only.
    )


def list_realtime_session_history(database: Any, quiz_id: str, teacher_uid: str) -> list[RealtimeSessionHistoryItem]:
    quiz_id = validate_document_id(quiz_id, "quiz ID")
    quiz_snapshot = database.collection(QUIZ_COLLECTION).document(quiz_id).get()
    if not quiz_snapshot.exists:
        raise HTTPException(status_code=404, detail="Quiz not found.")
    quiz = quiz_snapshot.to_dict() or {}
    class_id = quiz.get("target_class_id") or quiz.get("class_id")
    subject_id = quiz.get("subject_id")
    owns_quiz = quiz.get("teacher_id") == teacher_uid
    manages_assignment = (
        isinstance(class_id, str) and isinstance(subject_id, str)
        and require_active_class(database, class_id) is not None
        and require_active_subject(database, subject_id) is not None
        and teacher_can_manage_lesson(database, teacher_uid, class_id, subject_id)
    )
    if not owns_quiz and not manages_assignment:
        raise HTTPException(status_code=404, detail="Quiz not found.")
    sessions = database.collection(SESSION_COLLECTION).where(
        filter=FieldFilter("quiz_id", "==", quiz_id)
    ).stream()
    items = []
    for snapshot in sessions:
        data = snapshot.to_dict() or {}
        if data.get("status") not in {"completed", "closed"}:
            continue
        # Session authorization remains authoritative even for quiz managers.
        _teacher_session(database, snapshot.id, teacher_uid)
        items.append(RealtimeSessionHistoryItem(
            session_id=snapshot.id,
            quiz_id=quiz_id,
            title=data.get("title") or quiz.get("title") or "Realtime quiz",
            status=data["status"],
            completed_at=data.get("completed_at") or data.get("closed_at"),
            participant_count=data.get("participants_count", 0),
        ))
    return sorted(items, key=lambda item: item.completed_at or datetime.min.replace(tzinfo=timezone.utc), reverse=True)


def get_recoverable_realtime_session(
    database: Any,
    quiz_id: str,
    teacher_uid: str,
) -> RealtimeSessionResponse:
    quiz_id = validate_document_id(quiz_id, "quiz ID")
    quiz_snapshot = database.collection(QUIZ_COLLECTION).document(quiz_id).get()
    if not quiz_snapshot.exists:
        raise HTTPException(status_code=404, detail="Quiz not found.")
    quiz = quiz_snapshot.to_dict() or {}
    class_id = quiz.get("target_class_id") or quiz.get("class_id")
    subject_id = quiz.get("subject_id")
    if (
        not isinstance(class_id, str)
        or not isinstance(subject_id, str)
        or require_active_class(database, class_id) is None
        or require_active_subject(database, subject_id) is None
        or not teacher_can_manage_lesson(database, teacher_uid, class_id, subject_id)
    ):
        raise HTTPException(status_code=403, detail="You are not authorized for this quiz.")

    lock_snapshot = _session_lock_reference(database, quiz_id).get()
    session_id = (lock_snapshot.to_dict() or {}).get("active_session_id") if lock_snapshot.exists else None
    if not isinstance(session_id, str):
        raise HTTPException(status_code=404, detail="No recoverable Realtime session exists for this quiz.")
    session_ref, session = _teacher_session(database, session_id, teacher_uid)
    if session.get("quiz_id") != quiz_id or session.get("status") not in {"waiting", "active", "paused"}:
        raise HTTPException(status_code=404, detail="No recoverable Realtime session exists for this quiz.")
    return _session_view(database, session_ref.id, session, teacher_view=True)


def expire_waiting_realtime_session(database: Any, session_id: str, now: datetime) -> bool:
    session_ref = _session_reference(database, session_id)
    session_snapshot = session_ref.get()
    if not session_snapshot.exists:
        return False
    session = session_snapshot.to_dict() or {}
    quiz_id = session.get("quiz_id")
    room_code = session.get("room_code")
    if not isinstance(quiz_id, str) or not isinstance(room_code, str):
        return False
    lock_ref = _session_lock_reference(database, quiz_id)
    room_ref = database.collection(ROOM_CODE_COLLECTION).document(room_code)

    @firestore.transactional
    def expire(transaction):
        current_snapshot = session_ref.get(transaction=transaction)
        if not current_snapshot.exists:
            return False
        current = current_snapshot.to_dict() or {}
        expiration = current.get("waiting_expires_at")
        if not isinstance(expiration, datetime):
            created_at = current.get("created_at")
            expiration = (
                created_at + WAITING_SESSION_TIMEOUT
                if isinstance(created_at, datetime)
                else None
            )
        if (
            current.get("status") != "waiting"
            or not isinstance(expiration, datetime)
            or expiration > now
        ):
            return False

        current_quiz_id = current.get("quiz_id")
        current_room_code = current.get("room_code")
        if current_quiz_id != quiz_id or current_room_code != room_code:
            return False
        lock_snapshot = lock_ref.get(transaction=transaction)
        room_snapshot = room_ref.get(transaction=transaction)
        transaction.update(
            session_ref,
            {
                "status": "closed",
                "closed_at": SERVER_TIMESTAMP,
                "expiration_reason": "waiting_timeout",
                "updated_at": SERVER_TIMESTAMP,
            },
        )
        if (
            lock_snapshot.exists
            and (lock_snapshot.to_dict() or {}).get("active_session_id") == session_ref.id
        ):
            transaction.update(
                lock_ref,
                {"active_session_id": None, "updated_at": SERVER_TIMESTAMP},
            )
        if (
            room_snapshot.exists
            and (room_snapshot.to_dict() or {}).get("session_id") == session_ref.id
        ):
            transaction.delete(room_ref)
        return True

    return bool(expire(database.transaction()))


def run_realtime_expiry_sweep(database: Any, batch_size: int = 100) -> int:
    now = utc_now()
    waiting_candidates = (
        database.collection(SESSION_COLLECTION)
        .where(filter=FieldFilter("waiting_expires_at", "<=", now))
        .limit(batch_size)
        .stream()
    )
    legacy_waiting_candidates = (
        database.collection(SESSION_COLLECTION)
        .where(filter=FieldFilter("created_at", "<=", now - WAITING_SESSION_TIMEOUT))
        .limit(batch_size)
        .stream()
    )
    candidates_by_id = {
        candidate.id: candidate
        for candidate in (*waiting_candidates, *legacy_waiting_candidates)
    }
    changed = 0
    for candidate in candidates_by_id.values():
        try:
            if expire_waiting_realtime_session(database, candidate.id, now):
                changed += 1
        except HTTPException as exc:
            if exc.status_code == status.HTTP_409_CONFLICT:
                continue
            logger.warning(
                "Skipping expired waiting realtime quiz session %s due to HTTP status %s.",
                candidate.id,
                exc.status_code,
            )
        except Exception:
            logger.exception(
                "Failed to expire waiting realtime quiz session %s.",
                candidate.id,
            )

    candidates = (
        database.collection(SESSION_COLLECTION)
        .where(filter=FieldFilter("question_deadline", "<=", now))
        .limit(batch_size)
        .stream()
    )
    for candidate in candidates:
        try:
            session = candidate.to_dict() or {}
            current_question_index = session.get("current_question_index")
            if (
                session.get("status") == "active"
                and session.get("auto_advance") is True
                and isinstance(session.get("teacher_uid"), str)
            ):
                result = advance_realtime_session(
                    database,
                    candidate.id,
                    session["teacher_uid"],
                    automatic=True,
                )
                if result.current_question_index != current_question_index:
                    changed += 1
        except HTTPException as exc:
            if exc.status_code == status.HTTP_409_CONFLICT:
                continue
            logger.warning(
                "Skipping expired realtime quiz session %s due to HTTP status %s.",
                candidate.id,
                exc.status_code,
            )
        except Exception:
            logger.exception(
                "Failed to advance expired realtime quiz session %s.",
                candidate.id,
            )
    return changed
