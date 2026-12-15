"""Regenerate one quiz question without resetting the quiz (plan §5.2)."""

import unittest
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, SQLModel, create_engine

from app.ai.client import LLMProviderError
from app.api import lessons
from app.api.auth import verify_firebase_token
from app.db.models import Class, ClassTeacherAssignment, Lesson, LessonSection, Quiz, Subject, User
from app.db.session import get_session
from app.models.generation import GeneratedQuiz

NOW = datetime.now(timezone.utc)
CONTENT = {
    "schema_version": 1,
    "blocks": [
        {"type": "paragraph", "text": "Plants make food through photosynthesis using sunlight, water and carbon dioxide."},
        {"type": "paragraph", "text": "Chlorophyll is the green pigment that captures light energy inside the leaves."},
    ],
}
OTHER_CONTENT = {
    "schema_version": 1,
    "blocks": [{"type": "paragraph", "text": "Roots absorb water and minerals from the soil for the whole plant to use."}],
}


def tf(prompt):
    return {"type": "true_false", "prompt": prompt, "correct_answer": True, "points": 3,
            "explanation": "From the lesson.", "evidence": {"quote": "Chlorophyll is the green pigment", "block_index": 1}}


class FakeOrchestrator:
    def __init__(self):
        self.calls = []
        self.max_attempts = 2
        self.error = None
        self.passed = True
        self.question = {
            "type": "true_false", "prompt": "Chlorophyll captures light energy.", "correct_answer": True,
            "explanation": "The lesson says so.", "evidence": {"quote": "captures light energy", "block_index": 1},
        }

    def orchestrate_generation(self, lesson, request):
        self.calls.append((lesson, request))
        if self.error:
            raise self.error
        quiz = GeneratedQuiz(title="Q", topic="T", lesson_id=request.lesson_id, questions=[self.question])
        report = SimpleNamespace(is_valid=self.passed, status="passed" if self.passed else "failed",
                                 grounding_passed=self.passed, correctness_passed=True)
        return SimpleNamespace(success=self.passed, quiz=quiz, validation_report=report,
                               attempts=1, error_message=None if self.passed else "Failed grounding.")


class RegenerateQuestionTest(unittest.TestCase):
    def setUp(self) -> None:
        self.engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
        SQLModel.metadata.create_all(self.engine)
        with Session(self.engine) as s:
            s.add_all([
                User(uid="t1", role="teacher", created_at=NOW), User(uid="t2", role="teacher", created_at=NOW),
                Subject(id="sci", name="Science", code="SCI", teacher_ids=["t1", "t2"], created_at=NOW),
                Class(id="7a", name="7a", grade_level="7", section="A", school_year="2026", created_at=NOW),
            ])
            s.commit()
            s.add_all([
                ClassTeacherAssignment(id="a1", class_id="7a", subject_id="sci", teacher_uid="t1", created_at=NOW),
                Lesson(id="l1", teacher_id="t1", class_id="7a", subject_id="sci", title="Photosynthesis",
                       topic="Plants", content=CONTENT, created_at=NOW),
                Lesson(id="l2", teacher_id="t1", class_id="7a", subject_id="sci", title="Roots",
                       topic="Plants", content=OTHER_CONTENT, created_at=NOW),
            ])
            s.commit()
            s.add_all([LessonSection(lesson_id="l1", class_id="7a"), LessonSection(lesson_id="l2", class_id="7a")])
            s.add(Quiz(id="quiz", lesson_id="l1", source_lesson_ids=["l1", "l2"], class_id="7a", subject_id="sci",
                       teacher_id="t1", title="Draft", difficulty="hard", status="draft",
                       questions=[tf("Plants make food."), tf("Chlorophyll is green.")], created_at=NOW))
            s.commit()

        self.orchestrator = FakeOrchestrator()
        app = FastAPI()
        app.include_router(lessons.router, prefix="/api")

        def override_session():
            with Session(self.engine) as session:
                yield session

        self.token = {"uid": "t1", "role": "teacher"}
        app.dependency_overrides[get_session] = override_session
        app.dependency_overrides[verify_firebase_token] = lambda: dict(self.token)
        app.dependency_overrides[lessons.get_quiz_orchestrator] = lambda: self.orchestrator
        self.client = TestClient(app)
        self.firebase = patch("app.services.lesson_access_service.firebase_auth.get_user",
                              return_value=SimpleNamespace(disabled=False))
        self.firebase.start()

    def tearDown(self) -> None:
        self.firebase.stop()

    def regenerate(self, index=1, **body):
        payload = {"question_type": "true_false", "existing_prompts": ["Plants make food."], **body}
        return self.client.post(f"/api/quizzes/quiz/questions/{index}/regenerate", json=payload)

    def test_returns_one_validated_question_from_all_sources_without_saving(self) -> None:
        response = self.regenerate(instructions="Focus on pigments.")
        self.assertEqual(response.status_code, 200, response.text)
        body = response.json()
        self.assertEqual(body["question_index"], 1)
        self.assertEqual(body["question"]["prompt"], "Chlorophyll captures light energy.")

        lesson, request = self.orchestrator.calls[0]
        self.assertEqual(request.question_counts, {"true_false": 1})
        self.assertEqual(request.difficulty, "hard")
        self.assertIn("Focus on pigments.", request.instructions)
        self.assertIn("- Plants make food.", request.instructions)
        # Both saved source lessons are read.
        self.assertEqual({p.source_lesson_id for p in lesson.passages}, {"l1", "l2"})

        # The draft itself is untouched until the teacher saves.
        with Session(self.engine) as s:
            self.assertEqual([q["prompt"] for q in s.get(Quiz, "quiz").questions], ["Plants make food.", "Chlorophyll is green."])

    def test_errors_are_explicit(self) -> None:
        self.orchestrator.passed = False
        response = self.regenerate()
        self.assertEqual((response.status_code, response.json()["detail"]), (422, "Failed grounding."))

        self.orchestrator.passed = True
        self.orchestrator.error = LLMProviderError("down")
        self.assertEqual(self.regenerate().status_code, 502)

        self.orchestrator.error = None
        self.orchestrator.question = {**self.orchestrator.question, "type": "essay", "rubric": ["x"]}
        self.orchestrator.question.pop("correct_answer")
        self.assertEqual(self.regenerate().status_code, 422)

    def test_access_and_state_rules(self) -> None:
        self.token = {"uid": "t2", "role": "teacher"}
        self.assertEqual(self.regenerate().status_code, 404)
        self.token = {"uid": "s1", "role": "student"}
        self.assertEqual(self.regenerate().status_code, 403)
        self.token = {"uid": "t1", "role": "teacher"}
        self.assertEqual(self.regenerate(index=99).status_code, 422)
        with Session(self.engine) as s:
            quiz = s.get(Quiz, "quiz")
            quiz.delivery_mode = "realtime"
            s.add(quiz)
            s.commit()
        self.assertEqual(self.regenerate(question_type="essay").status_code, 422)
        with Session(self.engine) as s:
            quiz = s.get(Quiz, "quiz")
            quiz.status = "published"
            s.add(quiz)
            s.commit()
        self.assertEqual(self.regenerate().status_code, 409)
        self.assertEqual(self.orchestrator.calls, [])


if __name__ == "__main__":
    unittest.main()
