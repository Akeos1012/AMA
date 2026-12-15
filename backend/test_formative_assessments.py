import unittest
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import patch

from sqlalchemy.pool import StaticPool
from sqlmodel import Session, SQLModel, create_engine

from fastapi import HTTPException
from app.db.models import (
    Class,
    ClassMembership,
    ClassTeacherAssignment,
    Lesson,
    LessonModule,
    LessonSection,
    ModuleSection,
    Quiz,
    QuizAttempt,
    QuizAttemptDraft,
    QuizSection,
    Subject,
    User,
)
from app.models.generation import (
    GeneratedQuiz,
    MultipleChoiceQuestion,
    QuizValidationReport,
)
from app.services.lesson_quiz_service import (
    _validate_checkpoint_question_types,
    create_lesson_practice_quiz,
)
from app.services.student_quiz_service import (
    _start_or_resume_attempt,
    get_student_quiz,
    list_student_quizzes,
)


NOW = datetime.now(timezone.utc)
QUESTIONS = [
    {
        "type": "multiple_choice",
        "prompt": "Which material forms this layer?",
        "options": ["Rock", "Water", "Air", "Light"],
        "correct_answer": "Rock",
        "explanation": "Rock forms the layer.",
        "evidence": {"quote": "Rock forms the layer.", "block_index": 0},
    }
]


class FormativeAssessmentTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine(
            "sqlite://",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        SQLModel.metadata.create_all(self.engine)
        with Session(self.engine) as session:
            session.add_all(
                [
                    User(uid="teacher", role="teacher", name="Teacher", created_at=NOW),
                    User(uid="student-a", role="student", name="Student A", created_at=NOW),
                    User(uid="student-b", role="student", name="Student B", created_at=NOW),
                    Subject(
                        id="science",
                        name="Science",
                        code="SCI",
                        status="active",
                        teacher_ids=["teacher"],
                        grade_levels=["Grade 1"],
                        created_at=NOW,
                    ),
                    Class(
                        id="class-a",
                        name="A",
                        grade_level="Grade 1",
                        section="A",
                        school_year="2026",
                        status="active",
                        created_at=NOW,
                    ),
                    Class(
                        id="class-b",
                        name="B",
                        grade_level="Grade 1",
                        section="B",
                        school_year="2026",
                        status="active",
                        created_at=NOW,
                    ),
                    LessonModule(
                        id="module-1",
                        teacher_id="teacher",
                        class_id="class-a",
                        subject_id="science",
                        title="Earth Materials",
                        status="published",
                        published_at=NOW,
                        created_at=NOW,
                    ),
                    Lesson(
                        id="lesson-1",
                        teacher_id="teacher",
                        class_id="class-a",
                        subject_id="science",
                        module_id="module-1",
                        title="Rocks",
                        status="published",
                        content={
                            "blocks": [
                                {
                                    "type": "paragraph",
                                    "text": "Rock forms a solid layer in the Earth.",
                                },
                                # Practice generation needs at least 15
                                # substantive words of lesson text.
                                {
                                    "type": "paragraph",
                                    "text": "Minerals combine to make rocks, and weathering slowly breaks rocks into soil over time.",
                                },
                            ]
                        },
                        published_at=NOW,
                        created_at=NOW,
                    ),
                ]
            )
            session.commit()
            session.add_all(
                [
                    ClassTeacherAssignment(
                        id="assignment-a",
                        class_id="class-a",
                        subject_id="science",
                        teacher_uid="teacher",
                        status="active",
                        created_at=NOW,
                    ),
                    ClassTeacherAssignment(
                        id="assignment-b",
                        class_id="class-b",
                        subject_id="science",
                        teacher_uid="teacher",
                        status="active",
                        created_at=NOW,
                    ),
                    ClassMembership(
                        id="membership-a",
                        class_id="class-a",
                        student_uid="student-a",
                        status="active",
                        created_at=NOW,
                    ),
                    ClassMembership(
                        id="membership-b",
                        class_id="class-b",
                        student_uid="student-a",
                        status="active",
                        created_at=NOW,
                    ),
                    ClassMembership(
                        id="membership-student-b",
                        class_id="class-b",
                        student_uid="student-b",
                        status="active",
                        created_at=NOW,
                    ),
                    ModuleSection(module_id="module-1", class_id="class-a"),
                    ModuleSection(module_id="module-1", class_id="class-b"),
                    LessonSection(lesson_id="lesson-1", class_id="class-a"),
                    LessonSection(lesson_id="lesson-1", class_id="class-b"),
                ]
            )
            session.commit()
            session.add_all(
                [
                    self._quiz(
                        "checkpoint-v1",
                        assessment_kind="module_checkpoint",
                        formative_version=1,
                    ),
                    self._quiz(
                        "checkpoint-v2",
                        assessment_kind="module_checkpoint",
                        formative_version=2,
                    ),
                    self._quiz(
                        "practice",
                        assessment_kind="lesson_practice",
                        formative_version=1,
                    ),
                ]
            )
            session.commit()
            session.add_all(
                [
                    QuizSection(quiz_id="checkpoint-v1", class_id="class-a"),
                    QuizSection(quiz_id="checkpoint-v1", class_id="class-b"),
                    QuizSection(quiz_id="checkpoint-v2", class_id="class-a"),
                    QuizSection(quiz_id="practice", class_id="class-a"),
                    QuizSection(quiz_id="practice", class_id="class-b"),
                    QuizAttempt(
                        id="practice-attempt-1",
                        quiz_id="practice",
                        student_uid="student-a",
                        attempt_number=1,
                        answers=[{"question_id": 0, "answer": "Rock"}],
                        submitted_at=NOW,
                    ),
                ]
            )
            session.commit()

    def tearDown(self):
        self.engine.dispose()

    @staticmethod
    def _quiz(quiz_id, *, assessment_kind, formative_version):
        return Quiz(
            id=quiz_id,
            lesson_id="lesson-1",
            source_lesson_ids=["lesson-1"],
            source_module_id="module-1",
            class_id="class-a",
            subject_id="science",
            teacher_id="teacher",
            title=quiz_id,
            assessment_kind=assessment_kind,
            formative_version=formative_version,
            status="published",
            questions=QUESTIONS,
            target_class_id="class-a",
            published_at=NOW,
            published_by="teacher",
            created_at=NOW,
            updated_at=NOW,
        )

    def test_checkpoints_are_latest_per_class_and_practice_attempts_are_unlimited(self):
        with Session(self.engine) as session:
            student_a_quizzes = list_student_quizzes(session, "student-a")
            student_a_ids = {quiz.id for quiz in student_a_quizzes}
            self.assertEqual(
                student_a_ids,
                {"checkpoint-v1", "checkpoint-v2", "practice"},
            )

            student_b_quizzes = list_student_quizzes(session, "student-b")
            student_b_ids = {quiz.id for quiz in student_b_quizzes}
            self.assertEqual(student_b_ids, {"checkpoint-v1", "practice"})

            practice = next(quiz for quiz in student_a_quizzes if quiz.id == "practice")
            self.assertTrue(practice.unlimited_attempts)
            self.assertEqual(practice.attempts_used, 1)

            next_attempt = _start_or_resume_attempt(session, "practice", "student-a")
            self.assertIsNotNone(next_attempt)
            self.assertEqual(next_attempt.attempt_number, 2)

    def test_outdated_checkpoint_versions_cannot_be_opened_directly(self):
        with Session(self.engine) as session:
            session.add(User(uid="student-c", role="student", created_at=NOW))
            session.commit()
            session.add(
                ClassMembership(
                    id="membership-c", class_id="class-a", student_uid="student-c", created_at=NOW
                )
            )
            session.commit()

            # v2 is the newest checkpoint for class-a, so v1 is closed there.
            self.assertEqual(
                {quiz.id for quiz in list_student_quizzes(session, "student-c")},
                {"checkpoint-v2", "practice"},
            )
            with self.assertRaises(HTTPException) as raised:
                get_student_quiz(session, "checkpoint-v1", "student-c")
            self.assertEqual(raised.exception.status_code, 404)
            self.assertEqual(get_student_quiz(session, "checkpoint-v2", "student-c").id, "checkpoint-v2")

            # v1 is still the newest checkpoint for class-b.
            self.assertEqual(get_student_quiz(session, "checkpoint-v1", "student-b").id, "checkpoint-v1")

            # A v1 attempt started before v2 was published can be finished.
            session.add(
                QuizAttemptDraft(
                    id="draft-c", quiz_id="checkpoint-v1", student_uid="student-c",
                    answers=[], attempt_number=1, started_at=NOW,
                )
            )
            session.commit()
            self.assertEqual(get_student_quiz(session, "checkpoint-v1", "student-c").id, "checkpoint-v1")

    def test_new_checkpoint_drafts_do_not_collide_with_published_versions(self):
        from sqlalchemy.exc import IntegrityError

        with Session(self.engine) as session:
            # A second checkpoint draft for module-1 carries version 1 like the
            # published checkpoint-v1; only published versions must be unique.
            session.add(
                Quiz(
                    id="checkpoint-draft",
                    lesson_id="lesson-1",
                    source_module_id="module-1",
                    class_id="class-a",
                    subject_id="science",
                    teacher_id="teacher",
                    title="Next checkpoint",
                    assessment_kind="module_checkpoint",
                    formative_version=1,
                    status="draft",
                    questions=[],
                    created_at=NOW,
                )
            )
            session.commit()

            draft = session.get(Quiz, "checkpoint-draft")
            draft.status = "published"
            session.add(draft)
            with self.assertRaises(IntegrityError):
                session.commit()

    def test_publishing_checkpoints_numbers_versions_without_reuse(self):
        from datetime import timedelta

        from app.models.generation import PublishQuizRequest
        from app.services.lesson_quiz_service import publish_quiz

        def draft(session, quiz_id):
            session.add(
                Quiz(
                    id=quiz_id, lesson_id="lesson-1", source_lesson_ids=["lesson-1"],
                    source_module_id="module-1", class_id="class-a", subject_id="science",
                    teacher_id="teacher", title=quiz_id, assessment_kind="module_checkpoint",
                    formative_version=1, status="draft", questions=QUESTIONS, created_at=NOW,
                )
            )
            session.commit()

        def request():
            return PublishQuizRequest(
                title="Checkpoint", target_class_id="class-a", target_class_ids=["class-a"],
                opening_at=NOW + timedelta(hours=1), closing_at=NOW + timedelta(days=1),
            )

        with patch(
            "app.services.lesson_access_service.firebase_auth.get_user",
            return_value=SimpleNamespace(disabled=False),
        ), patch("app.services.lesson_quiz_service.QuizValidator") as validator, patch(
            "app.services.lesson_quiz_service.GeneratedQuiz"
        ), patch("app.services.lesson_quiz_service._extract_quiz_source_text"):
            validator.return_value.validate_quiz.return_value = SimpleNamespace(
                is_valid=True, status="passed"
            )
            with Session(self.engine) as session:
                subject = session.get(Subject, "science")
                subject.grade_levels = sorted({*(subject.grade_levels or []), "7", "Grade 7"})
                session.add(subject)
                session.commit()

                # Published v1 and v2 already exist for module-1.
                draft(session, "checkpoint-3")
                self.assertEqual(publish_quiz(session, "checkpoint-3", "teacher", request()).formative_version, 3)

                unpublished = session.get(Quiz, "checkpoint-3")
                unpublished.status = "draft"
                session.add(unpublished)
                session.commit()

                draft(session, "checkpoint-4")
                self.assertEqual(publish_quiz(session, "checkpoint-4", "teacher", request()).formative_version, 4)
                self.assertEqual(publish_quiz(session, "checkpoint-3", "teacher", request()).formative_version, 5)

    def test_module_checkpoints_reject_essay_questions(self):
        with self.assertRaises(HTTPException) as raised:
            _validate_checkpoint_question_types(
                "module_checkpoint",
                [{"type": "multiple_choice"}, {"type": "essay"}],
            )
        self.assertEqual(raised.exception.status_code, 422)
        _validate_checkpoint_question_types(
            "module_checkpoint",
            [{"type": "multiple_choice"}, {"type": "true_false"}],
        )
        _validate_checkpoint_question_types("official", [{"type": "essay"}])

    def test_practice_quiz_is_generated_once_per_published_lesson(self):
        question = MultipleChoiceQuestion(
            prompt="What forms this layer?",
            options=["Rock", "Water", "Air", "Light"],
            correct_answer="Rock",
            explanation="Rock forms the layer.",
            evidence={
                "quote": "Rock forms a solid layer in the Earth.",
                "block_index": 0,
                "source_lesson_id": "lesson-1",
            },
        )
        generated = SimpleNamespace(
            quiz=GeneratedQuiz(
                title="Practice",
                topic="Rocks",
                lesson_id="lesson-1",
                questions=[question],
            ),
            validation_report=QuizValidationReport(
                status="passed",
                is_valid=True,
                grounding_passed=True,
                correctness_passed=True,
            ),
            model="test-model",
        )
        with Session(self.engine) as session:
            practice = session.get(Quiz, "practice")
            for section in session.query(QuizSection).filter_by(quiz_id="practice").all():
                session.delete(section)
            for attempt in session.query(QuizAttempt).filter_by(quiz_id="practice").all():
                session.delete(attempt)
            session.delete(practice)
            session.commit()

            with patch(
                "app.services.lesson_quiz_service._run_generation",
                return_value=generated,
            ) as generate:
                first = create_lesson_practice_quiz(
                    session, "lesson-1", "student-a", SimpleNamespace()
                )
                second = create_lesson_practice_quiz(
                    session, "lesson-1", "student-a", SimpleNamespace()
                )

        self.assertEqual(first.id, second.id)
        self.assertEqual(first.assessment_kind, "lesson_practice")
        self.assertEqual(first.status, "published")
        generate.assert_called_once()


if __name__ == "__main__":
    unittest.main()
