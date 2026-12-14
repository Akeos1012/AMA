"""Background sweeps must back off from records that keep failing (#7, #8)."""

import unittest
from datetime import datetime, timedelta, timezone

from sqlmodel import Session, SQLModel, create_engine

from app.db.models import Class, Lesson, Quiz, QuizAttempt, QuizAttemptDraft, Subject, User
from app.services import student_quiz_service
from app.services.worker_backoff import FailureBackoff

NOW = datetime.now(timezone.utc)


class FakeClock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


class FailureBackoffTest(unittest.TestCase):
    def test_delay_doubles_up_to_the_cap_and_resets_on_success(self) -> None:
        clock = FakeClock()
        backoff = FailureBackoff(base_delay=30, max_delay=100, clock=clock)

        self.assertEqual(backoff.record_failure("a"), (1, 30))
        self.assertEqual(backoff.record_failure("a"), (2, 60))
        self.assertEqual(backoff.record_failure("a"), (3, 100))
        self.assertEqual(backoff.blocked_keys(), {"a"})

        clock.now += 101
        self.assertEqual(backoff.blocked_keys(), set())

        backoff.record_success("a")
        self.assertEqual(backoff.failure_count("a"), 0)
        self.assertEqual(backoff.record_failure("a"), (1, 30))


class ExpirySweepBackoffTest(unittest.TestCase):
    def setUp(self) -> None:
        self.clock = FakeClock()
        self.original_backoff = student_quiz_service.expiry_backoff
        student_quiz_service.expiry_backoff = FailureBackoff(clock=self.clock)

        self.engine = create_engine("sqlite://")
        SQLModel.metadata.create_all(self.engine)
        with Session(self.engine) as session:
            session.add_all(
                [
                    User(uid="t1", role="teacher", created_at=NOW),
                    User(uid="s1", role="student", created_at=NOW),
                    User(uid="s2", role="student", created_at=NOW),
                    Subject(id="sub", name="M", code="M", created_at=NOW),
                    Class(
                        id="c1",
                        name="A",
                        grade_level="7",
                        section="A",
                        school_year="2026",
                        created_at=NOW,
                    ),
                ]
            )
            session.commit()
            session.add(
                Lesson(
                    id="l1",
                    teacher_id="t1",
                    class_id="c1",
                    subject_id="sub",
                    title="L",
                    created_at=NOW,
                )
            )
            session.commit()
            base = dict(lesson_id="l1", class_id="c1", subject_id="sub", teacher_id="t1")
            session.add_all(
                [
                    # Stored questions are corrupt, so finalizing always fails.
                    Quiz(id="broken", title="B", questions={}, created_at=NOW, **base),
                    Quiz(
                        id="healthy",
                        title="H",
                        questions=[{"type": "true_false", "prompt": "p"}],
                        created_at=NOW,
                        **base,
                    ),
                ]
            )
            session.commit()
            past = NOW - timedelta(minutes=5)
            session.add_all(
                [
                    QuizAttemptDraft(
                        id="bad-attempt",
                        quiz_id="broken",
                        student_uid="s1",
                        deadline_at=past - timedelta(minutes=1),
                        started_at=past,
                    ),
                    QuizAttemptDraft(
                        id="good-attempt",
                        quiz_id="healthy",
                        student_uid="s2",
                        deadline_at=past,
                        started_at=past,
                    ),
                ]
            )
            session.commit()

    def tearDown(self) -> None:
        student_quiz_service.expiry_backoff = self.original_backoff

    def sweep(self) -> int:
        with Session(self.engine) as session:
            return student_quiz_service.run_expiry_sweep(session)

    def test_failing_attempt_does_not_block_others_and_is_not_retried_every_sweep(self) -> None:
        backoff = student_quiz_service.expiry_backoff
        with self.assertLogs("app.services.student_quiz_service", level="ERROR"):
            self.assertEqual(self.sweep(), 1)  # healthy attempt still finalized
        with Session(self.engine) as session:
            self.assertIsNotNone(session.get(QuizAttempt, "good-attempt"))
            self.assertEqual(session.get(QuizAttemptDraft, "bad-attempt").status, "in_progress")
        self.assertEqual(backoff.failure_count("bad-attempt"), 1)

        # The next sweeps inside the backoff window skip the broken attempt.
        self.assertEqual(self.sweep(), 0)
        self.assertEqual(self.sweep(), 0)
        self.assertEqual(backoff.failure_count("bad-attempt"), 1)

        # After the delay it is tried again, logged as a warning, and the
        # wait doubles.
        self.clock.now += 31
        with self.assertLogs("app.services.student_quiz_service", level="WARNING") as logs:
            self.sweep()
        self.assertTrue(any("2 failures" in line for line in logs.output))
        self.assertEqual(backoff.failure_count("bad-attempt"), 2)


if __name__ == "__main__":
    unittest.main()
