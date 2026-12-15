"""Grade Setup, Grading Sheet and the compliance report (#31)."""

import unittest
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, SQLModel, create_engine

from app.api import teacher_portal
from app.api.auth import verify_firebase_token
from app.db.models import (
    Activity,
    ActivitySection,
    ActivitySubmission,
    Class,
    ClassMembership,
    ClassTeacherAssignment,
    Lesson,
    Quiz,
    QuizAttempt,
    QuizSection,
    Subject,
    User,
)
from app.db.session import get_session
from app.services.grading_service import transmute

NOW = datetime.now(timezone.utc)
PAST = NOW - timedelta(days=1)
FUTURE = NOW + timedelta(days=3)


class TransmutationTest(unittest.TestCase):
    def test_deped_table_points(self) -> None:
        cases = {100: 100, 98.4: 99, 98.39: 98, 60: 75, 61.59: 75, 61.6: 76, 59.99: 74, 4: 61, 3.99: 60, 0: 60}
        for initial, expected in cases.items():
            self.assertEqual(transmute(initial), expected, initial)


class GradingApiTest(unittest.TestCase):
    def setUp(self) -> None:
        self.engine = create_engine(
            "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
        )
        SQLModel.metadata.create_all(self.engine)
        tf = {"type": "true_false", "prompt": "p", "correct_answer": True, "explanation": "e", "evidence": {"quote": "q"}}
        with Session(self.engine) as s:
            s.add_all(
                [User(uid="t1", role="teacher", name="T", created_at=NOW), User(uid="t2", role="teacher", name="T2", created_at=NOW)]
                + [User(uid=u, role="student", name=n, created_at=NOW) for u, n in [("ana", "Ana"), ("ben", "Ben"), ("cara", "Cara")]]
                + [Subject(id="sci", name="Science", code="SCI", teacher_ids=["t1", "t2"], created_at=NOW)]
                + [Class(id=c, name=c, grade_level="7", section=sec, school_year="2026", created_at=NOW) for c, sec in [("7a", "A"), ("7b", "B")]]
            )
            s.commit()
            s.add_all(
                [
                    ClassTeacherAssignment(id="a1", class_id="7a", subject_id="sci", teacher_uid="t1", created_at=NOW),
                    ClassTeacherAssignment(id="a2", class_id="7b", subject_id="sci", teacher_uid="t2", created_at=NOW),
                    Lesson(id="l1", teacher_id="t1", class_id="7a", subject_id="sci", title="L", status="published", created_at=NOW),
                ]
                + [ClassMembership(id=f"m-{u}", class_id="7a", student_uid=u, created_at=NOW) for u in ("ana", "ben", "cara")]
            )
            s.commit()
            s.add_all(
                [
                    Activity(id="act-due", teacher_id="t1", subject_id="sci", class_id="7a", title="Lab", due_at=PAST,
                             points=50, status="published", created_at=NOW),
                    Activity(id="act-later", teacher_id="t1", subject_id="sci", class_id="7a", title="Poster", due_at=FUTURE,
                             points=20, status="published", created_at=NOW),
                    Activity(id="act-draft", teacher_id="t1", subject_id="sci", class_id="7a", title="Draft", points=10,
                             status="draft", created_at=NOW),
                    Quiz(id="quiz", lesson_id="l1", class_id="7a", subject_id="sci", teacher_id="t1", title="Q1",
                         published_title="Quiz 1", questions=[tf, tf], status="published", target_class_id="7a",
                         published_grade_level="7", published_section="A", opening_at=PAST - timedelta(days=1),
                         closing_at=PAST, created_at=NOW),
                    Quiz(id="practice", lesson_id="l1", class_id="7a", subject_id="sci", teacher_id="t1",
                         title="Practice", questions=[tf, tf], status="published", target_class_id="7a",
                         assessment_kind="lesson_practice", closing_at=PAST, created_at=NOW),
                    Quiz(id="checkpoint", lesson_id="l1", class_id="7a", subject_id="sci", teacher_id="t1",
                         title="Checkpoint", questions=[tf, tf], status="published", target_class_id="7a",
                         assessment_kind="module_checkpoint", source_module_id="module-1",
                         formative_version=1, closing_at=PAST, created_at=NOW),
                ]
            )
            s.commit()
            s.add_all(
                [ActivitySection(activity_id=a, class_id="7a") for a in ("act-due", "act-later", "act-draft")]
                + [QuizSection(quiz_id=q, class_id="7a") for q in ("quiz", "practice", "checkpoint")]
                + [
                    ActivitySubmission(id="s-ana", activity_id="act-due", student_uid="ana", class_id="7a",
                                       submitted_at=PAST - timedelta(hours=2), score=40, graded_at=NOW, graded_by="t1"),
                    ActivitySubmission(id="s-ben", activity_id="act-due", student_uid="ben", class_id="7a",
                                       submitted_at=PAST - timedelta(hours=2)),
                    QuizAttempt(id="qa-ana", quiz_id="quiz", student_uid="ana", attempt_number=1,
                                answers=[{"question_id": 0, "answer": True}, {"question_id": 1, "answer": True}],
                                submitted_at=PAST - timedelta(hours=3)),
                    QuizAttempt(id="qa-practice-ana", quiz_id="practice", student_uid="ana", attempt_number=1,
                                answers=[{"question_id": 0, "answer": False}, {"question_id": 1, "answer": False}],
                                score=0, max_score=2, submitted_at=PAST - timedelta(hours=2)),
                    QuizAttempt(id="qa-checkpoint-ana", quiz_id="checkpoint", student_uid="ana", attempt_number=1,
                                answers=[{"question_id": 0, "answer": False}, {"question_id": 1, "answer": False}],
                                score=0, max_score=2, submitted_at=PAST - timedelta(hours=1)),
                ]
            )
            s.commit()

        app = FastAPI()
        app.include_router(teacher_portal.router, prefix="/api")

        def override_session():
            with Session(self.engine) as session:
                yield session

        self.token = {"uid": "t1", "role": "teacher"}
        app.dependency_overrides[get_session] = override_session
        app.dependency_overrides[verify_firebase_token] = lambda: dict(self.token)
        self.client = TestClient(app)
        self.firebase = patch(
            "app.services.lesson_access_service.firebase_auth.get_user",
            return_value=SimpleNamespace(disabled=False),
        )
        self.firebase.start()
        self.params = {"class_id": "7a", "subject_id": "sci"}

    def tearDown(self) -> None:
        self.firebase.stop()

    def test_compliance_report(self) -> None:
        report = self.client.get("/api/teacher/reports/compliance", params=self.params).json()
        items = {item["title"]: (item["complied"], item["not_complied"], item["pending"]) for item in report["items"]}
        # The draft activity is not part of the record.
        self.assertEqual(items, {"Lab": (2, 1, 0), "Poster": (0, 0, 3), "Quiz 1": (1, 2, 0)})
        students = {row["name"]: (row["complied"], row["missing"]) for row in report["students"]}
        self.assertEqual(students, {"Ana": (2, 0), "Ben": (1, 1), "Cara": (0, 2)})
        self.assertEqual((report["class_label"], report["subject_label"]), ("7 - A", "Science"))

    def test_grading_sheet_and_setup(self) -> None:
        sheet = self.client.get("/api/teacher/grading/sheet", params=self.params).json()
        self.assertEqual(sheet["weights"], {"ww": 30, "pt": 50, "qa": 20})
        rows = {row["name"]: row for row in sheet["students"]}
        # Ana: WW (quiz) 2/2 = 100, PT (Lab) 40/50 = 80; Poster not due yet.
        # (100×30 + 80×50) / 80 = 87.5 → transmuted 92.
        self.assertEqual(rows["Ana"]["components"], {"ww": 100.0, "pt": 80.0, "qa": None})
        self.assertEqual((rows["Ana"]["initial_grade"], rows["Ana"]["transmuted_grade"]), (87.5, 92))
        # Ben: quiz missing (0/2); his Lab is submitted but not graded, so left out.
        self.assertEqual(rows["Ben"]["components"], {"ww": 0.0, "pt": None, "qa": None})
        self.assertEqual((rows["Ben"]["initial_grade"], rows["Ben"]["transmuted_grade"], rows["Ben"]["ungraded_count"]), (0.0, 60, 1))
        # Cara: everything due is missing.
        self.assertEqual((rows["Cara"]["initial_grade"], rows["Cara"]["transmuted_grade"]), (0.0, 60))

        # Move the quiz to Quarterly Assessment and use 40/40/20.
        response = self.client.put(
            "/api/teacher/grading/setup",
            json={**self.params, "weights": {"ww": 40, "pt": 40, "qa": 20},
                  "components": [{"item_type": "quiz", "item_id": "quiz", "component": "qa"}]},
        )
        self.assertEqual(response.status_code, 200, response.text)
        self.assertTrue(response.json()["saved"])
        ana = next(row for row in self.client.get("/api/teacher/grading/sheet", params=self.params).json()["students"] if row["name"] == "Ana")
        # (80×40 + 100×20) / 60 = 86.67 → 91.
        self.assertEqual((ana["components"], ana["initial_grade"], ana["transmuted_grade"]),
                         ({"ww": None, "pt": 80.0, "qa": 100.0}, 86.67, 91))

    def test_setup_validation_and_access(self) -> None:
        bad_total = self.client.put("/api/teacher/grading/setup", json={**self.params, "weights": {"ww": 40, "pt": 40, "qa": 30}})
        self.assertEqual(bad_total.status_code, 422)
        foreign = self.client.put(
            "/api/teacher/grading/setup",
            json={**self.params, "weights": {"ww": 30, "pt": 50, "qa": 20},
                  "components": [{"item_type": "activity", "item_id": "act-draft", "component": "qa"}]},
        )
        self.assertEqual(foreign.status_code, 422)
        self.assertEqual(self.client.get("/api/teacher/grading/sheet", params={"class_id": "7b", "subject_id": "sci"}).status_code, 403)
        self.token = {"uid": "ana", "role": "student"}
        self.assertEqual(self.client.get("/api/teacher/reports/compliance", params=self.params).status_code, 403)


if __name__ == "__main__":
    unittest.main()
