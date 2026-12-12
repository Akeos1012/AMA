import asyncio
import threading
import unittest
from datetime import timedelta
from unittest.mock import patch

from fastapi import HTTPException
from firebase_admin import auth as firebase_auth

from app.api import quizzes
from app.models.realtime_quiz import RealtimeAnswerRequest
from app.services import realtime_quiz_service
from app.services.realtime_quiz_service import (
    advance_realtime_session,
    close_realtime_session,
    create_realtime_session,
    get_realtime_session,
    get_realtime_session_results,
    get_recoverable_realtime_session,
    join_realtime_session,
    pause_realtime_session,
    start_realtime_session,
    submit_realtime_answer,
    run_realtime_expiry_sweep,
)
from test_lessons import FakeDatabase, NOW


class FakeWebSocket:
    def __init__(self, auth_message):
        self.auth_message = auth_message
        self.close_calls = []

    async def accept(self):
        return None

    async def receive_json(self):
        return self.auth_message

    async def close(self, *, code, reason):
        self.close_calls.append((code, reason))


class LifecycleWebSocket(FakeWebSocket):
    def __init__(self, *, fail_on_send=None, disconnect_on_send=None):
        super().__init__({"token": "token"})
        self.sent_messages = []
        self.send_count = 0
        self.fail_on_send = fail_on_send
        self.disconnect_on_send = disconnect_on_send

    async def send_json(self, message):
        self.send_count += 1
        if self.fail_on_send == self.send_count:
            raise RuntimeError("send failed")
        if self.disconnect_on_send == self.send_count:
            raise quizzes.WebSocketDisconnect()
        self.sent_messages.append(message)


class FakeListener:
    def __init__(self):
        self.unsubscribe_count = 0

    def unsubscribe(self):
        self.unsubscribe_count += 1


class FakeListenerSource:
    def __init__(self, listener, *, trigger=False, fail=False):
        self.listener = listener
        self.trigger = trigger
        self.fail = fail

    def where(self, *_args, filter=None):
        return self

    def on_snapshot(self, callback):
        if self.fail:
            raise RuntimeError("listener registration failed")
        if self.trigger:
            asyncio.get_running_loop().call_soon(callback)
        return self.listener


class FakeListenerDatabase:
    def __init__(self, sources):
        self.sources = iter(sources)

    def collection(self, _name):
        return next(self.sources)


class FakeRealtimeResponse:
    def __init__(self, status):
        self.status = status

    def model_dump(self, **_kwargs):
        return {"status": self.status}


class RealtimeQuizServiceTests(unittest.TestCase):
    def setUp(self):
        self.database = FakeDatabase()
        self.database.collection("classes").documents.update(
            {
                "class-1": {
                    "status": "active",
                    "grade_level": "Grade 1",
                    "section": "A",
                },
                "class-2": {
                    "status": "active",
                    "grade_level": "Grade 2",
                    "section": "B",
                },
            }
        )
        self.database.collection("subjects").documents["subject-1"] = {
            "status": "active",
            "teacher_ids": ["teacher-1"],
        }
        self.database.collection("class_teacher_assignments").documents["assignment-1"] = {
            "class_id": "class-1",
            "subject_id": "subject-1",
            "teacher_uid": "teacher-1",
            "status": "active",
        }
        self.database.collection("class_memberships").documents.update(
            {
                "membership-1": {
                    "class_id": "class-1",
                    "student_uid": "student-1",
                    "status": "active",
                },
                "membership-2": {
                    "class_id": "class-2",
                    "student_uid": "student-2",
                    "status": "active",
                },
            }
        )
        self.database.collection("users").documents.update(
            {
                "student-1": {"name": "Student One"},
                "student-2": {"name": "Student Two"},
            }
        )
        self.database.collection("quizzes").documents["quiz-realtime"] = {
            "teacher_id": "teacher-1",
            "class_id": "class-1",
            "subject_id": "subject-1",
            "title": "Live science quiz",
            "delivery_mode": "realtime",
            "status": "draft",
            "question_timer_seconds": 20,
            "max_participants": 3,
            "allow_late_joining": False,
            "display_leaderboard": True,
            "show_correct_answers": True,
            "auto_advance": False,
            "questions": [
                {
                    "type": "multiple_choice",
                    "prompt": "Which organelle generates ATP?",
                    "options": ["Mitochondria", "Ribosome", "Nucleus", "Vacuole"],
                    "correct_answer": "Mitochondria",
                },
                {
                    "type": "identification",
                    "prompt": "What molecule stores usable cellular energy?",
                    "correct_answer": "ATP",
                    "accepted_alternatives": ["adenosine triphosphate"],
                },
            ],
        }

    def create_session(self):
        return create_realtime_session(
            self.database,
            "quiz-realtime",
            "teacher-1",
        )

    def run_websocket_lifecycle(self, websocket, states, sources):
        database = FakeListenerDatabase(sources[1:])
        with (
            patch.object(quizzes, "get_database", return_value=database),
            patch.object(
                quizzes,
                "_session_reference",
                return_value=sources[0],
            ),
            patch.object(
                quizzes.firebase_auth,
                "verify_id_token",
                return_value={"uid": "student-1", "role": "student"},
            ),
            patch.object(quizzes, "validate_active_account"),
            patch.object(quizzes, "get_realtime_session", side_effect=states),
        ):
            asyncio.run(quizzes.realtime_session_websocket(websocket, "session-1"))

    def test_websocket_valid_token_verification_checks_revocation(self):
        websocket = FakeWebSocket({"token": "valid-token"})
        decoded_token = {"uid": "student-1", "role": "student"}
        access_denied = HTTPException(status_code=403, detail="denied")
        with (
            patch.object(quizzes, "get_database", return_value=self.database),
            patch.object(
                quizzes.firebase_auth,
                "verify_id_token",
                return_value=decoded_token,
            ) as verify_token,
            patch.object(quizzes, "validate_active_account"),
            patch.object(
                quizzes,
                "get_realtime_session",
                side_effect=access_denied,
            ),
        ):
            asyncio.run(quizzes.realtime_session_websocket(websocket, "session-1"))

        verify_token.assert_called_once_with("valid-token", check_revoked=True)
        self.assertEqual(websocket.close_calls[0][0], 1008)

    def test_websocket_token_failures_close_with_1008(self):
        failures = (
            firebase_auth.ExpiredIdTokenError("expired", cause=None),
            firebase_auth.RevokedIdTokenError("revoked"),
            firebase_auth.UserDisabledError("disabled"),
            firebase_auth.InvalidIdTokenError("invalid"),
        )
        for failure in failures:
            with self.subTest(type=type(failure).__name__):
                websocket = FakeWebSocket({"token": "token"})
                with (
                    patch.object(quizzes, "get_database", return_value=self.database),
                    patch.object(
                        quizzes.firebase_auth,
                        "verify_id_token",
                        side_effect=failure,
                    ),
                ):
                    asyncio.run(
                        quizzes.realtime_session_websocket(websocket, "session-1")
                    )
                self.assertEqual(websocket.close_calls[0][0], 1008)
                self.assertNotIn("token", websocket.close_calls[0][1].lower())

    def test_websocket_malformed_or_missing_auth_closes_with_1008(self):
        for auth_message in ([], {}, {"token": ""}, {"token": None}):
            with self.subTest(auth_message=auth_message):
                websocket = FakeWebSocket(auth_message)
                with patch.object(quizzes, "get_database", return_value=self.database):
                    asyncio.run(
                        quizzes.realtime_session_websocket(websocket, "session-1")
                    )
                self.assertEqual(websocket.close_calls[0][0], 1008)

    def test_websocket_unexpected_verification_error_closes_with_1011(self):
        websocket = FakeWebSocket({"token": "token"})
        with (
            patch.object(quizzes, "get_database", return_value=self.database),
            patch.object(
                quizzes.firebase_auth,
                "verify_id_token",
                side_effect=RuntimeError("unexpected verification failure"),
            ),
        ):
            asyncio.run(quizzes.realtime_session_websocket(websocket, "session-1"))

        self.assertEqual(websocket.close_calls[0][0], 1011)
        self.assertNotIn("unexpected verification failure", websocket.close_calls[0][1])

    def test_websocket_preserves_teacher_and_student_session_authorization(self):
        for role, uid, keyword in (
            ("teacher", "teacher-1", "teacher_uid"),
            ("student", "student-1", "student_uid"),
        ):
            with self.subTest(role=role):
                websocket = FakeWebSocket({"token": "token"})
                access_denied = HTTPException(status_code=403, detail="denied")
                with (
                    patch.object(quizzes, "get_database", return_value=self.database),
                    patch.object(
                        quizzes.firebase_auth,
                        "verify_id_token",
                        return_value={"uid": uid, "role": role},
                    ),
                    patch.object(quizzes, "validate_active_account"),
                    patch.object(
                        quizzes,
                        "get_realtime_session",
                        side_effect=access_denied,
                    ) as get_session,
                ):
                    asyncio.run(
                        quizzes.realtime_session_websocket(websocket, "session-1")
                    )
                self.assertEqual(websocket.close_calls[0][0], 1008)
                self.assertEqual(get_session.call_args.kwargs, {keyword: uid})

    def test_websocket_completed_session_sends_final_snapshot_and_closes(self):
        listeners = [FakeListener() for _ in range(3)]
        sources = [
            FakeListenerSource(listeners[0], trigger=True),
            FakeListenerSource(listeners[1], trigger=True),
            FakeListenerSource(listeners[2], trigger=True),
        ]
        websocket = LifecycleWebSocket()
        self.run_websocket_lifecycle(
            websocket,
            [FakeRealtimeResponse("active"), FakeRealtimeResponse("completed")],
            sources,
        )

        self.assertEqual(websocket.sent_messages[-1]["data"]["status"], "completed")
        self.assertEqual(websocket.close_calls, [(4000, "Realtime session ended.")])
        self.assertEqual([listener.unsubscribe_count for listener in listeners], [1, 1, 1])
        self.assertEqual(websocket.send_count, 2)

    def test_websocket_closed_session_sends_final_snapshot_without_heartbeat(self):
        listeners = [FakeListener() for _ in range(3)]
        sources = [
            FakeListenerSource(listeners[0], trigger=True),
            FakeListenerSource(listeners[1], trigger=True),
            FakeListenerSource(listeners[2], trigger=True),
        ]
        websocket = LifecycleWebSocket()
        self.run_websocket_lifecycle(
            websocket,
            [FakeRealtimeResponse("active"), FakeRealtimeResponse("closed")],
            sources,
        )

        self.assertEqual(websocket.sent_messages[-1]["data"]["status"], "closed")
        self.assertEqual(websocket.close_calls[0][0], 4000)
        self.assertNotIn({"type": "heartbeat"}, websocket.sent_messages)

    def test_websocket_listener_cleanup_handles_disconnect_and_unexpected_errors(self):
        for websocket in (
            LifecycleWebSocket(disconnect_on_send=2),
            LifecycleWebSocket(fail_on_send=2),
        ):
            listeners = [FakeListener() for _ in range(3)]
            sources = [
                FakeListenerSource(listeners[0], trigger=True),
                FakeListenerSource(listeners[1], trigger=True),
                FakeListenerSource(listeners[2], trigger=True),
            ]
            self.run_websocket_lifecycle(
                websocket,
                [FakeRealtimeResponse("active"), FakeRealtimeResponse("active")],
                sources,
            )
            self.assertEqual([listener.unsubscribe_count for listener in listeners], [1, 1, 1])

    def test_websocket_partial_listener_registration_cleans_up_prior_listeners(self):
        first = FakeListener()
        sources = [
            FakeListenerSource(first),
            FakeListenerSource(FakeListener(), fail=True),
            FakeListenerSource(FakeListener()),
        ]
        websocket = LifecycleWebSocket()
        self.run_websocket_lifecycle(
            websocket,
            [FakeRealtimeResponse("active")],
            sources,
        )

        self.assertEqual(first.unsubscribe_count, 1)
        self.assertEqual(websocket.close_calls[0][0], 1011)

    def test_websocket_listener_cleanup_continues_after_unsubscribe_failure(self):
        class FailingListener(FakeListener):
            def unsubscribe(self):
                self.unsubscribe_count += 1
                raise RuntimeError("cleanup failed")

        listeners = [FailingListener(), FakeListener(), FakeListener()]
        sources = [
            FakeListenerSource(listeners[0], trigger=True),
            FakeListenerSource(listeners[1], trigger=True),
            FakeListenerSource(listeners[2], trigger=True),
        ]
        websocket = LifecycleWebSocket()
        self.run_websocket_lifecycle(
            websocket,
            [FakeRealtimeResponse("active"), FakeRealtimeResponse("completed")],
            sources,
        )

        self.assertEqual([listener.unsubscribe_count for listener in listeners], [1, 1, 1])

    def test_websocket_nonterminal_session_does_not_use_terminal_close_code(self):
        listeners = [FakeListener() for _ in range(3)]
        sources = [
            FakeListenerSource(listeners[0], trigger=True),
            FakeListenerSource(listeners[1], trigger=True),
            FakeListenerSource(listeners[2], trigger=True),
        ]
        websocket = LifecycleWebSocket(disconnect_on_send=4)
        self.run_websocket_lifecycle(
            websocket,
            [
                FakeRealtimeResponse("active"),
                FakeRealtimeResponse("active"),
                FakeRealtimeResponse("active"),
            ],
            sources,
        )

        self.assertNotIn(4000, [code for code, _reason in websocket.close_calls])

    def test_pause_resume_keeps_configured_scoring_duration_and_elapsed_time(self):
        self.database.collection("class_memberships").documents["membership-3"] = {
            "class_id": "class-1", "student_uid": "student-3", "status": "active",
        }
        self.database.collection("users").documents["student-3"] = {"name": "Student Three"}
        session = self.create_session()
        join_realtime_session(self.database, session.room_code, "student-1")
        join_realtime_session(self.database, session.room_code, "student-3")
        with patch("app.services.realtime_quiz_service.utc_now", return_value=NOW):
            start_realtime_session(self.database, session.session_id, "teacher-1")
        with patch("app.services.realtime_quiz_service.utc_now", return_value=NOW + timedelta(seconds=5)):
            submit_realtime_answer(self.database, session.session_id, "student-1", RealtimeAnswerRequest(answer="Mitochondria"))
            pause_realtime_session(self.database, session.session_id, "teacher-1")
        paused = self.database.documents["realtime_quiz_sessions"][session.session_id]
        self.assertEqual(paused["paused_elapsed_ms"], 5000)
        self.assertEqual(paused["question_timer_seconds"], 20)
        with patch("app.services.realtime_quiz_service.utc_now", return_value=NOW + timedelta(minutes=1)):
            pause_realtime_session(self.database, session.session_id, "teacher-1", resume=True)
        with patch("app.services.realtime_quiz_service.utc_now", return_value=NOW + timedelta(minutes=1, seconds=5)):
            submit_realtime_answer(self.database, session.session_id, "student-3", RealtimeAnswerRequest(answer="Mitochondria"))
        docs = self.database.collection("realtime_quiz_responses").documents.values()
        scores = {item["student_uid"]: (item["score_awarded"], item["response_time_ms"]) for item in docs}
        self.assertEqual(scores["student-1"], (750, 5000))
        self.assertEqual(scores["student-3"], (500, 10000))

    def test_negative_clock_skew_does_not_create_negative_elapsed_time(self):
        session = self.create_session()
        join_realtime_session(self.database, session.room_code, "student-1")
        with patch("app.services.realtime_quiz_service.utc_now", return_value=NOW):
            start_realtime_session(self.database, session.session_id, "teacher-1")
        with patch("app.services.realtime_quiz_service.utc_now", return_value=NOW - timedelta(seconds=1)):
            submit_realtime_answer(self.database, session.session_id, "student-1", RealtimeAnswerRequest(answer="Mitochondria"))
        response = next(iter(self.database.collection("realtime_quiz_responses").documents.values()))
        self.assertEqual(response["response_time_ms"], 0)

    def test_existing_student_can_rejoin_active_session_without_resetting_results(self):
        session = self.create_session()
        join_realtime_session(self.database, session.room_code, "student-1")
        with patch("app.services.realtime_quiz_service.utc_now", return_value=NOW):
            start_realtime_session(self.database, session.session_id, "teacher-1")
        with patch("app.services.realtime_quiz_service.utc_now", return_value=NOW + timedelta(seconds=5)):
            submit_realtime_answer(self.database, session.session_id, "student-1", RealtimeAnswerRequest(answer="Mitochondria"))

        participant_ref = realtime_quiz_service._participant_reference(self.database, session.session_id, "student-1")
        participant_before = participant_ref.get().to_dict()
        responses_before = {
            key: value.copy()
            for key, value in self.database.documents["realtime_quiz_responses"].items()
        }
        participant_count = len(self.database.documents["realtime_quiz_participants"])
        rejoined = join_realtime_session(self.database, session.room_code, "student-1")

        self.assertEqual(rejoined.status, "active")
        self.assertEqual(len(self.database.documents["realtime_quiz_participants"]), participant_count)
        self.assertEqual(participant_ref.get().to_dict(), participant_before)
        self.assertEqual(self.database.documents["realtime_quiz_responses"], responses_before)

    def test_new_student_still_cannot_late_join_when_disabled(self):
        self.database.collection("class_memberships").documents["membership-3"] = {
            "class_id": "class-1", "student_uid": "student-3", "status": "active",
        }
        self.database.collection("users").documents["student-3"] = {"name": "Student Three"}
        session = self.create_session()
        join_realtime_session(self.database, session.room_code, "student-1")
        with patch("app.services.realtime_quiz_service.utc_now", return_value=NOW):
            start_realtime_session(self.database, session.session_id, "teacher-1")

        with self.assertRaises(HTTPException) as rejected:
            join_realtime_session(self.database, session.room_code, "student-3")
        self.assertEqual(rejected.exception.status_code, 409)
        self.assertEqual(len(self.database.documents["realtime_quiz_participants"]), 1)

    def test_student_from_another_class_cannot_rejoin_active_session(self):
        session = self.create_session()
        join_realtime_session(self.database, session.room_code, "student-1")
        with patch("app.services.realtime_quiz_service.utc_now", return_value=NOW):
            start_realtime_session(self.database, session.session_id, "teacher-1")
        with self.assertRaises(HTTPException) as rejected:
            join_realtime_session(self.database, session.room_code, "student-2")
        self.assertEqual(rejected.exception.status_code, 403)

    def test_teacher_can_recover_waiting_active_and_paused_sessions(self):
        session = self.create_session()
        waiting = get_recoverable_realtime_session(self.database, "quiz-realtime", "teacher-1")
        self.assertEqual((waiting.session_id, waiting.status), (session.session_id, "waiting"))

        with patch("app.services.realtime_quiz_service.utc_now", return_value=NOW):
            start_realtime_session(self.database, session.session_id, "teacher-1")
        active = get_recoverable_realtime_session(self.database, "quiz-realtime", "teacher-1")
        self.assertEqual((active.session_id, active.status), (session.session_id, "active"))

        with patch("app.services.realtime_quiz_service.utc_now", return_value=NOW + timedelta(seconds=2)):
            pause_realtime_session(self.database, session.session_id, "teacher-1")
        paused = get_recoverable_realtime_session(self.database, "quiz-realtime", "teacher-1")
        self.assertEqual((paused.session_id, paused.status), (session.session_id, "paused"))

    def test_waiting_session_expiration_preserves_recovery_before_deadline(self):
        session = self.create_session()
        expiration = self.database.documents["realtime_quiz_sessions"][session.session_id][
            "waiting_expires_at"
        ]

        with patch.object(realtime_quiz_service, "utc_now", return_value=expiration - timedelta(seconds=1)):
            self.assertEqual(run_realtime_expiry_sweep(self.database), 0)
        recovered = get_recoverable_realtime_session(self.database, "quiz-realtime", "teacher-1")
        self.assertEqual(recovered.status, "waiting")

    def test_waiting_session_expiration_closes_and_releases_its_resources(self):
        session = self.create_session()
        session_data = self.database.documents["realtime_quiz_sessions"][session.session_id]
        expiration = session_data["waiting_expires_at"]

        with patch.object(realtime_quiz_service, "utc_now", return_value=expiration):
            self.assertEqual(run_realtime_expiry_sweep(self.database), 1)

        stored = self.database.documents["realtime_quiz_sessions"][session.session_id]
        self.assertEqual(stored["status"], "closed")
        self.assertEqual(stored["expiration_reason"], "waiting_timeout")
        self.assertEqual(
            self.database.documents["realtime_quiz_locks"]["quiz-realtime"]["active_session_id"],
            None,
        )
        self.assertNotIn(session.room_code, self.database.documents["realtime_quiz_room_codes"])
        with self.assertRaises(HTTPException) as not_recoverable:
            get_recoverable_realtime_session(self.database, "quiz-realtime", "teacher-1")
        self.assertEqual(not_recoverable.exception.status_code, 404)

    def test_waiting_expiration_preserves_session_history_and_is_idempotent(self):
        session = self.create_session()
        expiration = self.database.documents["realtime_quiz_sessions"][session.session_id][
            "waiting_expires_at"
        ]

        with patch.object(realtime_quiz_service, "utc_now", return_value=expiration):
            self.assertEqual(run_realtime_expiry_sweep(self.database), 1)
            self.assertEqual(run_realtime_expiry_sweep(self.database), 0)

        stored = self.database.documents["realtime_quiz_sessions"][session.session_id]
        self.assertEqual(stored["status"], "closed")
        self.assertIn("closed_at", stored)

    def test_waiting_expiration_does_not_change_active_or_paused_sessions(self):
        active = self.create_session()
        start_realtime_session(self.database, active.session_id, "teacher-1")
        now = self.database.documents["realtime_quiz_sessions"][active.session_id][
            "question_deadline"
        ] + timedelta(minutes=1)

        with patch.object(realtime_quiz_service, "utc_now", return_value=now):
            self.assertEqual(run_realtime_expiry_sweep(self.database), 0)

        self.assertEqual(
            self.database.documents["realtime_quiz_sessions"][active.session_id]["status"],
            "active",
        )

        close_realtime_session(self.database, active.session_id, "teacher-1")
        paused = self.create_session()
        start_realtime_session(self.database, paused.session_id, "teacher-1")
        pause_realtime_session(self.database, paused.session_id, "teacher-1")
        with patch.object(realtime_quiz_service, "utc_now", return_value=now):
            self.assertEqual(run_realtime_expiry_sweep(self.database), 0)
        self.assertEqual(
            self.database.documents["realtime_quiz_sessions"][paused.session_id]["status"],
            "paused",
        )

    def test_waiting_expiration_never_releases_a_newer_lock(self):
        session = self.create_session()
        session_data = self.database.documents["realtime_quiz_sessions"][session.session_id]
        expiration = session_data["waiting_expires_at"]
        self.database.documents["realtime_quiz_locks"]["quiz-realtime"]["active_session_id"] = "newer-session"

        with patch.object(realtime_quiz_service, "utc_now", return_value=expiration):
            self.assertEqual(run_realtime_expiry_sweep(self.database), 1)

        self.assertEqual(
            self.database.documents["realtime_quiz_locks"]["quiz-realtime"]["active_session_id"],
            "newer-session",
        )

    def test_waiting_expiration_never_deletes_a_room_for_another_session(self):
        session = self.create_session()
        session_data = self.database.documents["realtime_quiz_sessions"][session.session_id]
        expiration = session_data["waiting_expires_at"]
        self.database.documents["realtime_quiz_room_codes"][session.room_code]["session_id"] = "newer-session"

        with patch.object(realtime_quiz_service, "utc_now", return_value=expiration):
            self.assertEqual(run_realtime_expiry_sweep(self.database), 1)

        self.assertEqual(
            self.database.documents["realtime_quiz_room_codes"][session.room_code]["session_id"],
            "newer-session",
        )

    def test_waiting_expiration_rechecks_session_status_before_closing(self):
        session = self.create_session()
        session_data = self.database.documents["realtime_quiz_sessions"][session.session_id]
        expiration = session_data["waiting_expires_at"]
        start_realtime_session(self.database, session.session_id, "teacher-1")

        with patch.object(realtime_quiz_service, "utc_now", return_value=expiration):
            self.assertEqual(run_realtime_expiry_sweep(self.database), 0)

        self.assertEqual(
            self.database.documents["realtime_quiz_sessions"][session.session_id]["status"],
            "active",
        )

    def test_teacher_cannot_recover_inaccessible_or_other_quiz_sessions(self):
        session = self.create_session()
        with self.assertRaises(HTTPException) as unauthorized:
            get_recoverable_realtime_session(self.database, "quiz-realtime", "teacher-2")
        self.assertEqual(unauthorized.exception.status_code, 403)
        with self.assertRaises(HTTPException) as missing:
            get_recoverable_realtime_session(self.database, "missing-quiz", "teacher-1")
        self.assertEqual(missing.exception.status_code, 404)
        self.assertEqual(session.status, "waiting")

    def test_completed_and_closed_sessions_are_not_recoverable(self):
        completed = self.create_session()
        with patch("app.services.realtime_quiz_service.utc_now", return_value=NOW):
            start_realtime_session(self.database, completed.session_id, "teacher-1")
            advance_realtime_session(self.database, completed.session_id, "teacher-1")
            advance_realtime_session(self.database, completed.session_id, "teacher-1")
        with self.assertRaises(HTTPException) as no_completed:
            get_recoverable_realtime_session(self.database, "quiz-realtime", "teacher-1")
        self.assertEqual(no_completed.exception.status_code, 404)

        closed = self.create_session()
        close_realtime_session(self.database, closed.session_id, "teacher-1")
        with self.assertRaises(HTTPException) as no_closed:
            get_recoverable_realtime_session(self.database, "quiz-realtime", "teacher-1")
        self.assertEqual(no_closed.exception.status_code, 404)

    def test_missing_recoverable_session_returns_not_found(self):
        with self.assertRaises(HTTPException) as missing:
            get_recoverable_realtime_session(self.database, "quiz-realtime", "teacher-1")
        self.assertEqual(missing.exception.status_code, 404)

    def test_room_code_join_timer_scoring_and_duplicate_answer_guard(self):
        session = self.create_session()
        self.assertEqual(len(session.room_code), 6)
        student_session = join_realtime_session(
            self.database,
            session.room_code.lower(),
            "student-1",
        )
        self.assertEqual(student_session.status, "waiting")
        self.assertIsNone(student_session.room_code)

        with patch("app.services.realtime_quiz_service.utc_now", return_value=NOW):
            started = start_realtime_session(
                self.database,
                session.session_id,
                "teacher-1",
            )
        self.assertEqual(started.status, "active")
        self.assertNotIn("correct_answer", str(started.current_question))

        with patch("app.services.realtime_quiz_service.utc_now", return_value=NOW):
            accepted = submit_realtime_answer(
                self.database,
                session.session_id,
                "student-1",
                RealtimeAnswerRequest(answer="Mitochondria"),
            )
        self.assertTrue(accepted.accepted)
        with self.assertRaises(HTTPException) as duplicate:
            submit_realtime_answer(
                self.database,
                session.session_id,
                "student-1",
                RealtimeAnswerRequest(answer="Ribosome"),
            )
        self.assertEqual(duplicate.exception.status_code, 409)

        with patch("app.services.realtime_quiz_service.utc_now", return_value=NOW):
            before_reveal = get_realtime_session(
                self.database,
                session.session_id,
                student_uid="student-1",
            )
        self.assertTrue(before_reveal.student_has_submitted)
        self.assertEqual(before_reveal.student_submitted_answer, "Mitochondria")
        self.assertIsNone(before_reveal.correct_answer)
        self.assertEqual(before_reveal.correct_responses, 0)

        with patch(
            "app.services.realtime_quiz_service.utc_now",
            return_value=NOW + timedelta(seconds=21),
        ):
            after_deadline = get_realtime_session(
                self.database,
                session.session_id,
                student_uid="student-1",
            )
        self.assertTrue(after_deadline.answer_revealed)
        self.assertEqual(after_deadline.correct_answer, "Mitochondria")
        self.assertEqual(after_deadline.correct_responses, 1)

    def test_student_submission_projection_is_private_and_resets_on_advance(self):
        session = self.create_session()
        join_realtime_session(self.database, session.room_code, "student-1")
        with patch("app.services.realtime_quiz_service.utc_now", return_value=NOW):
            start_realtime_session(self.database, session.session_id, "teacher-1")

        unanswered = get_realtime_session(
            self.database, session.session_id, student_uid="student-1"
        )
        self.assertFalse(unanswered.student_has_submitted)
        self.assertIsNone(unanswered.student_submitted_answer)

        with patch("app.services.realtime_quiz_service.utc_now", return_value=NOW):
            submit_realtime_answer(
                self.database,
                session.session_id,
                "student-1",
                RealtimeAnswerRequest(answer="Mitochondria"),
            )

        student_view = get_realtime_session(
            self.database, session.session_id, student_uid="student-1"
        )
        teacher_view = get_realtime_session(
            self.database, session.session_id, teacher_uid="teacher-1"
        )
        self.assertTrue(student_view.student_has_submitted)
        self.assertEqual(student_view.student_submitted_answer, "Mitochondria")
        self.assertFalse(teacher_view.student_has_submitted)
        self.assertIsNone(teacher_view.student_submitted_answer)
        self.assertNotIn("student_submitted_answer", teacher_view.current_question or {})

        advanced = advance_realtime_session(
            self.database, session.session_id, "teacher-1"
        )
        self.assertEqual(advanced.current_question_index, 1)
        next_question = get_realtime_session(
            self.database, session.session_id, student_uid="student-1"
        )
        self.assertFalse(next_question.student_has_submitted)
        self.assertIsNone(next_question.student_submitted_answer)

    def test_auto_progression_waits_for_deadline_and_preserves_submission_cutoff(self):
        quiz = self.database.documents["quizzes"]["quiz-realtime"]
        quiz["auto_advance"] = True
        quiz["show_correct_answers"] = False
        session = self.create_session()
        join_realtime_session(self.database, session.room_code, "student-1")
        with patch("app.services.realtime_quiz_service.utc_now", return_value=NOW):
            started = start_realtime_session(
                self.database,
                session.session_id,
                "teacher-1",
            )
        deadline = started.question_deadline

        with patch(
            "app.services.realtime_quiz_service.utc_now",
            return_value=deadline - timedelta(milliseconds=1),
        ):
            self.assertEqual(run_realtime_expiry_sweep(self.database), 0)
        self.assertEqual(
            self.database.documents["realtime_quiz_sessions"][session.session_id][
                "current_question_index"
            ],
            0,
        )

        with patch(
            "app.services.realtime_quiz_service.utc_now",
            return_value=deadline,
        ):
            with self.assertRaises(HTTPException) as expired:
                submit_realtime_answer(
                    self.database,
                    session.session_id,
                    "student-1",
                    RealtimeAnswerRequest(answer="Mitochondria"),
                )
            self.assertEqual(expired.exception.status_code, 409)
            self.assertEqual(run_realtime_expiry_sweep(self.database), 1)

        advanced = self.database.documents["realtime_quiz_sessions"][
            session.session_id
        ]
        self.assertEqual(advanced["current_question_index"], 1)
        self.assertEqual(advanced["question_started_at"], deadline)

    def test_expiry_sweep_recovers_overdue_session_after_restart(self):
        self.database.documents["quizzes"]["quiz-realtime"]["auto_advance"] = True
        self.database.documents["quizzes"]["quiz-realtime"]["show_correct_answers"] = False
        session = self.create_session()
        join_realtime_session(self.database, session.room_code, "student-1")
        with patch("app.services.realtime_quiz_service.utc_now", return_value=NOW):
            start_realtime_session(self.database, session.session_id, "teacher-1")
        stored_session = self.database.documents["realtime_quiz_sessions"][
            session.session_id
        ]
        stored_session["question_deadline"] = NOW - timedelta(seconds=3)

        with patch("app.services.realtime_quiz_service.utc_now", return_value=NOW):
            advanced_count = run_realtime_expiry_sweep(self.database)

        self.assertEqual(advanced_count, 1)
        self.assertEqual(stored_session["current_question_index"], 1)

    def test_concurrent_advances_cannot_advance_the_same_question_twice(self):
        session = self.create_session()
        with patch("app.services.realtime_quiz_service.utc_now", return_value=NOW):
            start_realtime_session(self.database, session.session_id, "teacher-1")

        self.database.transaction_barrier = threading.Barrier(2)
        outcomes = []

        def advance():
            try:
                advance_realtime_session(
                    self.database,
                    session.session_id,
                    "teacher-1",
                )
                outcomes.append("advanced")
            except HTTPException as error:
                outcomes.append(error.status_code)
            except Exception as error:
                outcomes.append(error)

        workers = [threading.Thread(target=advance) for _ in range(2)]
        with patch("app.services.realtime_quiz_service.utc_now", return_value=NOW):
            for worker in workers:
                worker.start()
            for worker in workers:
                worker.join(timeout=10)
        self.database.transaction_barrier = None

        self.assertTrue(all(not worker.is_alive() for worker in workers))
        self.assertCountEqual(outcomes, ["advanced", 409])
        self.assertEqual(
            self.database.documents["realtime_quiz_sessions"][session.session_id][
                "current_question_index"
            ],
            1,
        )

    def test_concurrent_expiry_workers_commit_only_one_progression(self):
        quiz = self.database.documents["quizzes"]["quiz-realtime"]
        quiz["auto_advance"] = True
        quiz["show_correct_answers"] = False
        session = self.create_session()
        with patch("app.services.realtime_quiz_service.utc_now", return_value=NOW):
            started = start_realtime_session(
                self.database,
                session.session_id,
                "teacher-1",
            )
        deadline = started.question_deadline
        session_key = ("realtime_quiz_sessions", session.session_id)
        version_before = self.database.document_versions[session_key]
        self.database.transaction_barrier = threading.Barrier(2)
        outcomes = []

        def sweep():
            try:
                outcomes.append(run_realtime_expiry_sweep(self.database))
            except Exception as error:
                outcomes.append(error)

        workers = [threading.Thread(target=sweep) for _ in range(2)]
        with patch(
            "app.services.realtime_quiz_service.utc_now",
            return_value=deadline,
        ):
            for worker in workers:
                worker.start()
            for worker in workers:
                worker.join(timeout=10)
        self.database.transaction_barrier = None

        self.assertTrue(all(not worker.is_alive() for worker in workers))
        self.assertTrue(all(isinstance(result, int) for result in outcomes))
        self.assertEqual(self.database.document_versions[session_key], version_before + 1)
        self.assertEqual(
            self.database.documents["realtime_quiz_sessions"][session.session_id][
                "current_question_index"
            ],
            1,
        )

    def test_students_cannot_join_sessions_assigned_to_another_class(self):
        session = self.create_session()
        with self.assertRaises(HTTPException) as unauthorized:
            join_realtime_session(
                self.database,
                session.room_code,
                "student-2",
            )
        self.assertEqual(unauthorized.exception.status_code, 403)

    def test_teacher_can_advance_and_close_session_results_are_retained(self):
        session = self.create_session()
        join_realtime_session(self.database, session.room_code, "student-1")
        start_realtime_session(self.database, session.session_id, "teacher-1")
        next_question = advance_realtime_session(
            self.database,
            session.session_id,
            "teacher-1",
        )
        self.assertEqual(next_question.current_question_index, 1)
        closed = close_realtime_session(
            self.database,
            session.session_id,
            "teacher-1",
        )
        self.assertEqual(closed.status, "closed")
        results = get_realtime_session_results(
            self.database,
            session.session_id,
            teacher_uid="teacher-1",
        )
        self.assertEqual(results.participants[0].student_uid, "student-1")
        with self.assertRaises(HTTPException):
            join_realtime_session(self.database, session.room_code, "student-1")

    def test_student_final_results_hide_other_participants_when_leaderboard_disabled(self):
        self.database.documents["quizzes"]["quiz-realtime"]["display_leaderboard"] = False
        self.database.collection("class_memberships").documents["membership-3"] = {
            "class_id": "class-1",
            "student_uid": "student-2",
            "status": "active",
        }
        session = self.create_session()
        join_realtime_session(self.database, session.room_code, "student-1")
        join_realtime_session(self.database, session.room_code, "student-2")
        close_realtime_session(self.database, session.session_id, "teacher-1")

        student_results = get_realtime_session_results(
            self.database,
            session.session_id,
            student_uid="student-1",
        )
        teacher_results = get_realtime_session_results(
            self.database,
            session.session_id,
            teacher_uid="teacher-1",
        )
        self.assertEqual(
            [participant.student_uid for participant in student_results.participants],
            [None],
        )
        self.assertEqual(
            {participant.student_uid for participant in teacher_results.participants},
            {"student-1", "student-2"},
        )

    def test_realtime_quiz_with_essays_cannot_be_hosted(self):
        self.database.documents["quizzes"]["quiz-realtime"]["questions"].append(
            {"type": "essay", "prompt": "Explain your answer."}
        )
        with self.assertRaises(HTTPException) as rejected:
            self.create_session()
        self.assertEqual(rejected.exception.status_code, 422)

    def test_failing_session_does_not_prevent_later_candidates_from_advancing(self):
        self.database.documents["quizzes"]["quiz-realtime-2"] = {
            **self.database.documents["quizzes"]["quiz-realtime"],
            "auto_advance": True,
            "show_correct_answers": False,
        }
        self.database.documents["realtime_quiz_sessions"] = {
            "session-bad": {
                "quiz_id": "quiz-realtime",
                "class_id": "class-1",
                "subject_id": "subject-1",
                "teacher_uid": "teacher-1",
                "title": "Bad session",
                "status": "active",
                "auto_advance": True,
                "show_correct_answers": False,
                "current_question_index": 0,
                "question_order": [0, 1],
                "question_timer_seconds": 20,
                "question_deadline": NOW - timedelta(seconds=10),
                "room_code": "BAD123",
            },
            "session-http-500": {
                "quiz_id": "quiz-realtime",
                "class_id": "class-1",
                "subject_id": "subject-1",
                "teacher_uid": "teacher-1",
                "title": "Corrupt session",
                "status": "active",
                "auto_advance": True,
                "show_correct_answers": False,
                "current_question_index": "invalid",
                "question_order": [0, 1],
                "question_timer_seconds": 20,
                "question_deadline": NOW - timedelta(seconds=8),
                "room_code": "ERR500",
            },
            "session-conflict": {
                "quiz_id": "quiz-realtime",
                "class_id": "class-1",
                "subject_id": "subject-1",
                "teacher_uid": "teacher-1",
                "title": "Conflict session",
                "status": "active",
                "auto_advance": True,
                "show_correct_answers": False,
                "current_question_index": 0,
                "question_order": [0, 1],
                "question_timer_seconds": 20,
                "question_deadline": NOW - timedelta(seconds=6),
                "room_code": "CNF409",
            },
            "session-good": {
                "quiz_id": "quiz-realtime-2",
                "class_id": "class-1",
                "subject_id": "subject-1",
                "teacher_uid": "teacher-1",
                "title": "Healthy session",
                "status": "active",
                "auto_advance": True,
                "show_correct_answers": False,
                "current_question_index": 0,
                "question_order": [0, 1],
                "question_timer_seconds": 20,
                "question_deadline": NOW - timedelta(seconds=2),
                "room_code": "GOOD01",
            },
        }

        real_advance = realtime_quiz_service.advance_realtime_session

        def fake_advance(database, session_id, teacher_uid, *, automatic=False):
            if session_id == "session-bad":
                raise RuntimeError("Unexpected transaction error")
            if session_id == "session-conflict":
                raise HTTPException(status_code=409, detail="Only an active session can advance.")
            return real_advance(database, session_id, teacher_uid, automatic=automatic)

        with (
            patch.object(realtime_quiz_service, "utc_now", return_value=NOW),
            patch.object(
                realtime_quiz_service,
                "advance_realtime_session",
                side_effect=fake_advance,
            ),
            self.assertLogs(realtime_quiz_service.logger, level="WARNING") as logs,
        ):
            advanced = run_realtime_expiry_sweep(self.database)

        self.assertEqual(advanced, 1)
        self.assertEqual(
            self.database.documents["realtime_quiz_sessions"]["session-good"][
                "current_question_index"
            ],
            1,
        )
        self.assertEqual(
            self.database.documents["realtime_quiz_sessions"]["session-bad"][
                "current_question_index"
            ],
            0,
        )
        log_output = "\n".join(logs.output)
        self.assertIn(
            "Failed to advance expired realtime quiz session session-bad.",
            log_output,
        )
        self.assertIn(
            "Skipping expired realtime quiz session session-http-500 due to HTTP status 500.",
            log_output,
        )
        self.assertNotIn("session-conflict", log_output)
        self.assertNotIn("teacher-1", log_output)
        self.assertNotIn("Student One", log_output)

    def test_http_conflict_alone_does_not_fail_or_log_error(self):
        self.database.documents["realtime_quiz_sessions"] = {
            "session-conflict": {
                "quiz_id": "quiz-realtime",
                "class_id": "class-1",
                "subject_id": "subject-1",
                "teacher_uid": "teacher-1",
                "title": "Conflict session",
                "status": "active",
                "auto_advance": True,
                "show_correct_answers": False,
                "current_question_index": 0,
                "question_order": [0, 1],
                "question_timer_seconds": 20,
                "question_deadline": NOW - timedelta(seconds=5),
                "room_code": "CNF409",
            },
        }
        with (
            patch.object(realtime_quiz_service, "utc_now", return_value=NOW),
            patch.object(
                realtime_quiz_service,
                "advance_realtime_session",
                side_effect=HTTPException(
                    status_code=409,
                    detail="Only an active session can advance.",
                ),
            ),
            self.assertNoLogs(realtime_quiz_service.logger, level="WARNING"),
        ):
            advanced = run_realtime_expiry_sweep(self.database)

        self.assertEqual(advanced, 0)


if __name__ == "__main__":
    unittest.main()
