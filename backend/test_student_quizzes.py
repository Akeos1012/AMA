import unittest
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import patch

from fastapi import FastAPI, HTTPException, Request
from fastapi.testclient import TestClient

from app.api import quizzes
from test_lessons import FakeDatabase, NOW


class StudentQuizApiTests(unittest.TestCase):
    def setUp(self):
        self.database = FakeDatabase()
        self.accounts = {
            "student-1": SimpleNamespace(disabled=False),
            "student-2": SimpleNamespace(disabled=False),
            "teacher-1": SimpleNamespace(disabled=False),
            "teacher-2": SimpleNamespace(disabled=False),
        }
        self.database.collection("users").documents.update(
            {
                "student-1": {"role": "student", "status": "active", "name": "Student One"},
                "student-2": {"role": "student", "status": "active", "name": "Student Two"},
                "teacher-1": {"role": "teacher", "status": "active"},
                "teacher-2": {"role": "teacher", "status": "active"},
            }
        )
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
        self.database.collection("class_memberships").documents["membership-1"] = {
            "class_id": "class-1",
            "student_uid": "student-1",
            "status": "active",
        }
        self.database.collection("class_memberships").documents["membership-2"] = {
            "class_id": "class-2",
            "student_uid": "student-2",
            "status": "active",
        }
        self.seed_quiz("quiz-published", status="published")
        self.seed_quiz("quiz-draft", status="draft")
        self.seed_quiz("quiz-other-class", class_id="class-2", status="published")

        app = FastAPI()
        app.include_router(quizzes.router, prefix="/api")
        app.dependency_overrides[quizzes.verify_firebase_token] = self.mock_verify_token
        self.database_patch = patch.object(quizzes, "get_database", return_value=self.database)
        self.auth_patch = patch.object(
            quizzes.firebase_auth,
            "get_user",
            side_effect=self.get_account,
        )
        self.database_patch.start()
        self.auth_patch.start()
        self.addCleanup(self.database_patch.stop)
        self.addCleanup(self.auth_patch.stop)
        self.client = TestClient(app)

    def mock_verify_token(self, request: Request):
        token = request.headers.get("authorization", "").removeprefix("Bearer ").strip()
        roles = {
            "student-1": "student",
            "student-2": "student",
            "teacher-1": "teacher",
            "teacher-2": "teacher",
        }
        if token not in roles:
            raise HTTPException(status_code=401, detail="Invalid Firebase ID token")
        return {"uid": token, "role": roles[token]}

    def get_account(self, uid):
        try:
            return self.accounts[uid]
        except KeyError:
            raise quizzes.firebase_auth.UserNotFoundError("User not found", uid) from None

    def seed_quiz(
        self,
        quiz_id,
        class_id="class-1",
        status="published",
        opening_at=None,
        closing_at=None,
    ):
        self.database.collection("quizzes").documents[quiz_id] = {
            "lesson_id": "lesson-1",
            "class_id": class_id,
            "subject_id": "subject-1",
            "teacher_id": "teacher-1",
            "target_class_id": class_id,
            "title": "Cell Energy Quiz",
            "published_title": "Cell Energy Quiz",
            "published_grade_level": "Grade 1" if class_id == "class-1" else "Grade 2",
            "published_section": "A" if class_id == "class-1" else "B",
            "description": "Review quiz",
            "opening_at": opening_at,
            "closing_at": closing_at,
            "status": status,
            "questions": [
                {
                    "type": "multiple_choice",
                    "prompt": "Which organelle generates ATP?",
                    "options": ["Mitochondria", "Ribosome", "Nucleus", "Vacuole"],
                    "correct_answer": "Mitochondria",
                    "explanation": "Mitochondria generate ATP.",
                    "evidence": {"quote": "private", "block_index": 0},
                },
                {
                    "type": "essay",
                    "prompt": "Explain cellular energy.",
                    "rubric": ["Mention ATP"],
                    "sample_solution": "Private sample",
                    "explanation": "Private explanation",
                    "evidence": {"quote": "private", "block_index": 0},
                },
            ],
            "validation_report": {"status": "passed"},
            "model_id": "private-model",
            "created_at": NOW,
            "updated_at": NOW,
            "published_at": NOW if status == "published" else None,
        }

    def headers(self, uid="student-1"):
        return {"Authorization": f"Bearer {uid}"}

    def test_authorized_student_lists_published_quizzes(self):
        response = self.client.get("/api/student/quizzes", headers=self.headers())
        self.assertEqual(response.status_code, 200)
        self.assertEqual([quiz["id"] for quiz in response.json()], ["quiz-published"])
        self.assertEqual(response.json()[0]["status"], "open")
        self.assertNotIn("questions", response.json()[0])

    def test_drafts_and_other_classes_are_excluded(self):
        response = self.client.get("/api/student/quizzes", headers=self.headers())
        ids = [quiz["id"] for quiz in response.json()]
        self.assertNotIn("quiz-draft", ids)
        self.assertNotIn("quiz-other-class", ids)

    def test_student_can_get_authorized_quiz_detail(self):
        response = self.client.get(
            "/api/student/quizzes/quiz-published",
            headers=self.headers(),
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["id"], "quiz-published")

    def test_direct_detail_cannot_bypass_class_authorization(self):
        response = self.client.get(
            "/api/student/quizzes/quiz-other-class",
            headers=self.headers(),
        )
        self.assertEqual(response.status_code, 404)

    def test_published_target_class_controls_student_access(self):
        self.database.documents["quizzes"]["quiz-published"]["target_class_id"] = "class-2"
        self.database.documents["class_teacher_assignments"]["assignment-2"] = {
            "class_id": "class-2",
            "subject_id": "subject-1",
            "teacher_uid": "teacher-1",
            "status": "active",
        }
        response_for_original_class = self.client.get(
            "/api/student/quizzes",
            headers=self.headers("student-1"),
        )
        self.assertEqual(response_for_original_class.json(), [])

        response_for_target_class = self.client.get(
            "/api/student/quizzes",
            headers=self.headers("student-2"),
        )
        self.assertIn(
            "quiz-published",
            [item["id"] for item in response_for_target_class.json()],
        )
        detail = self.client.get(
            "/api/student/quizzes/quiz-published",
            headers=self.headers("student-2"),
        )
        self.assertEqual(detail.status_code, 200)

    def test_restricted_fields_are_not_returned(self):
        response = self.client.get(
            "/api/student/quizzes/quiz-published",
            headers=self.headers(),
        )
        self.assertEqual(response.status_code, 200)
        payload = response.json()
        restricted = {
            "correct_answer", "accepted_alternatives", "explanation", "evidence",
            "correct_option_index", "rubric", "sample_solution", "validation_report",
            "teacher_id", "model_id",
        }
        self.assertTrue(restricted.isdisjoint(payload))
        for question in payload["questions"]:
            self.assertTrue(restricted.isdisjoint(question))

    def test_inactive_membership_is_rejected(self):
        self.database.documents["class_memberships"]["membership-1"]["status"] = "inactive"
        response = self.client.get("/api/student/quizzes", headers=self.headers())
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), [])

    def test_inactive_class_or_subject_is_rejected(self):
        self.database.documents["classes"]["class-1"]["status"] = "inactive"
        response = self.client.get("/api/student/quizzes", headers=self.headers())
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), [])

        self.database.documents["classes"]["class-1"]["status"] = "active"
        self.database.documents["subjects"]["subject-1"]["status"] = "inactive"
        response = self.client.get("/api/student/quizzes", headers=self.headers())
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), [])

    def test_missing_active_assignment_is_rejected(self):
        self.database.documents["class_teacher_assignments"]["assignment-1"]["status"] = "inactive"
        response = self.client.get("/api/student/quizzes", headers=self.headers())
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), [])

    @patch("app.services.student_quiz_service.utc_now")
    def test_scheduled_and_closed_quizzes_are_listed_but_not_openable(self, mock_now):
        mock_now.return_value = NOW
        self.database.documents["quizzes"]["quiz-published"].update(
            {
                "opening_at": NOW + timedelta(hours=1),
                "closing_at": NOW + timedelta(hours=2),
            }
        )
        before = self.client.get("/api/student/quizzes", headers=self.headers())
        self.assertEqual(before.json()[0]["status"], "scheduled")
        before_detail = self.client.get(
            "/api/student/quizzes/quiz-published",
            headers=self.headers(),
        )
        self.assertEqual(before_detail.status_code, 404)

        mock_now.return_value = NOW + timedelta(hours=3)
        after = self.client.get("/api/student/quizzes", headers=self.headers())
        self.assertEqual(after.json()[0]["status"], "closed")
        after_detail = self.client.get(
            "/api/student/quizzes/quiz-published",
            headers=self.headers(),
        )
        self.assertEqual(after_detail.status_code, 404)

    @patch("app.services.student_quiz_service.utc_now")
    def test_student_can_open_quiz_only_during_availability_window(self, mock_now):
        mock_now.return_value = NOW
        self.database.documents["quizzes"]["quiz-published"].update(
            {
                "opening_at": NOW,
                "closing_at": NOW + timedelta(hours=1),
                "published_title": "Scheduled publication title",
                "published_description": "Published copy",
                "published_grade_level": "Grade 1",
                "published_section": "A",
            }
        )

        response = self.client.get(
            "/api/student/quizzes/quiz-published",
            headers=self.headers(),
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["title"], "Scheduled publication title")
        self.assertEqual(response.json()["grade_level"], "Grade 1")
        self.assertEqual(
            response.json()["questions"][0]["prompt"],
            "Which organelle generates ATP?",
        )
        self.assertNotIn("correct_answer", response.json()["questions"][0])

    @patch("app.services.student_quiz_service.utc_now")
    def test_timed_quiz_exposes_safe_settings_and_decreasing_time(self, mock_now):
        mock_now.return_value = NOW
        self.database.documents["quizzes"]["quiz-published"].update(
            {
                "student_instructions": "Answer every question.",
                "time_limit_minutes": 1,
                "passing_score_percentage": 80,
            }
        )

        first = self.client.get(
            "/api/student/quizzes/quiz-published",
            headers=self.headers(),
        )

        self.assertEqual(first.status_code, 200)
        self.assertEqual(first.json()["student_instructions"], "Answer every question.")
        self.assertEqual(first.json()["time_limit_minutes"], 1)
        self.assertEqual(first.json()["passing_score_percentage"], 80)
        self.assertEqual(first.json()["time_remaining_seconds"], 60)
        self.assertNotIn("correct_answer", str(first.json()))

        mock_now.return_value = NOW + timedelta(seconds=21)
        subsequent = self.client.get(
            "/api/student/quizzes/quiz-published",
            headers=self.headers(),
        )
        self.assertEqual(subsequent.status_code, 200)
        self.assertEqual(subsequent.json()["time_remaining_seconds"], 39)

    @patch("app.services.student_quiz_service.utc_now")
    def test_submission_after_quiz_time_limit_is_rejected(self, mock_now):
        mock_now.return_value = NOW
        self.database.documents["quizzes"]["quiz-published"]["time_limit_minutes"] = 1
        opened = self.client.get(
            "/api/student/quizzes/quiz-published",
            headers=self.headers(),
        )
        self.assertEqual(opened.status_code, 200)

        mock_now.return_value = NOW + timedelta(minutes=1, seconds=1)
        response = self.client.post(
            "/api/student/quizzes/quiz-published/submit",
            headers=self.headers(),
            json={
                "answers": [
                    {"question_id": 0, "answer": "Mitochondria"},
                    {"question_id": 1, "answer": "ATP"},
                ]
            },
        )

        self.assertEqual(response.status_code, 409)
        self.assertIn("time limit has expired", response.json()["detail"])
        self.assertEqual(self.database.documents.get("quiz_attempts", {}), {})

    @patch("app.services.student_quiz_service.utc_now")
    def test_student_submission_is_one_time_and_marks_quiz_answered(self, mock_now):
        mock_now.return_value = NOW
        answers = {
            "answers": [
                {"question_id": 0, "answer": "Mitochondria"},
                {"question_id": 1, "answer": "Cellular energy is stored in ATP."},
            ]
        }
        submitted = self.client.post(
            "/api/student/quizzes/quiz-published/submit",
            headers=self.headers(),
            json=answers,
        )
        self.assertEqual(submitted.status_code, 200)
        self.assertEqual(submitted.json(), {"id": "quiz-published", "status": "answered"})

        listed = self.client.get("/api/student/quizzes", headers=self.headers())
        self.assertEqual(listed.json()[0]["status"], "answered")
        self.assertEqual(
            self.client.get(
                "/api/student/quizzes/quiz-published",
                headers=self.headers(),
            ).status_code,
            404,
        )
        duplicate = self.client.post(
            "/api/student/quizzes/quiz-published/submit",
            headers=self.headers(),
            json=answers,
        )
        self.assertEqual(duplicate.status_code, 409)

    @patch("app.services.student_quiz_service.utc_now")
    def test_submission_after_closing_time_is_rejected(self, mock_now):
        mock_now.return_value = NOW + timedelta(hours=2)
        self.database.documents["quizzes"]["quiz-published"].update(
            {
                "opening_at": NOW,
                "closing_at": NOW + timedelta(hours=1),
            }
        )
        response = self.client.post(
            "/api/student/quizzes/quiz-published/submit",
            headers=self.headers(),
            json={
                "answers": [
                    {"question_id": 0, "answer": "Mitochondria"},
                    {"question_id": 1, "answer": "ATP"},
                ]
            },
        )
        self.assertEqual(response.status_code, 404)
        self.assertEqual(self.database.documents.get("quiz_attempts", {}), {})

    def test_invalid_quiz_answer_is_rejected_without_saving_attempt(self):
        response = self.client.post(
            "/api/student/quizzes/quiz-published/submit",
            headers=self.headers(),
            json={
                "answers": [
                    {"question_id": 0, "answer": "Not an option"},
                    {"question_id": 1, "answer": "ATP"},
                ]
            },
        )
        self.assertEqual(response.status_code, 422)
        self.assertEqual(self.database.documents.get("quiz_attempts", {}), {})

    def test_boolean_and_identification_answers_are_validated_by_question_type(self):
        self.database.documents["quizzes"]["quiz-published"]["questions"] = [
            {"type": "true_false", "prompt": "The Earth orbits the Sun."},
            {"type": "identification", "prompt": "Name the star at the center."},
        ]
        response = self.client.post(
            "/api/student/quizzes/quiz-published/submit",
            headers=self.headers(),
            json={
                "answers": [
                    {"question_id": 0, "answer": True},
                    {"question_id": 1, "answer": "The Sun"},
                ]
            },
        )
        self.assertEqual(response.status_code, 200)

    def test_missing_schedule_fields_are_compatible(self):
        self.database.documents["quizzes"]["quiz-published"].pop("opening_at")
        self.database.documents["quizzes"]["quiz-published"].pop("closing_at")
        response = self.client.get("/api/student/quizzes", headers=self.headers())
        self.assertEqual(response.status_code, 200)
        self.assertEqual([item["id"] for item in response.json()], ["quiz-published"])

    def test_missing_or_invalid_authentication_is_rejected(self):
        missing = self.client.get("/api/student/quizzes")
        invalid = self.client.get(
            "/api/student/quizzes",
            headers={"Authorization": "Bearer unknown"},
        )
        self.assertEqual(missing.status_code, 401)
        self.assertEqual(invalid.status_code, 401)

    def test_inactive_student_account_is_rejected(self):
        self.database.documents["users"]["student-1"]["status"] = "inactive"
        response = self.client.get("/api/student/quizzes", headers=self.headers())
        self.assertEqual(response.status_code, 403)

    def test_teacher_cannot_use_student_quiz_routes(self):
        response = self.client.get(
            "/api/student/quizzes",
            headers=self.headers("teacher-1"),
        )
        self.assertEqual(response.status_code, 403)

    def test_teacher_results_report_roster_completion_and_pending_essay_grade(self):
        self.database.collection("class_memberships").documents["membership-3"] = {
            "class_id": "class-1",
            "student_uid": "student-2",
            "status": "active",
        }
        submitted = self.client.post(
            "/api/student/quizzes/quiz-published/submit",
            headers=self.headers("student-1"),
            json={
                "answers": [
                    {"question_id": 0, "answer": "Mitochondria"},
                    {"question_id": 1, "answer": "ATP stores usable energy."},
                ]
            },
        )
        self.assertEqual(submitted.status_code, 200)

        response = self.client.get(
            "/api/quizzes/quiz-published/results",
            headers=self.headers("teacher-1"),
        )
        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["title"], "Cell Energy Quiz")
        self.assertEqual(payload["target_grade"], "Grade 1")
        self.assertEqual(payload["target_section"], "A")
        self.assertEqual(payload["total_students_assigned"], 2)
        self.assertEqual(payload["students_submitted"], 1)
        self.assertEqual(payload["completion_percentage"], 50)
        students = {item["student_uid"]: item for item in payload["students"]}
        self.assertEqual(students["student-1"]["name"], "Student One")
        self.assertEqual(students["student-1"]["score"]["earned_points"], 1)
        self.assertFalse(students["student-1"]["score"]["is_final"])
        self.assertEqual(students["student-1"]["score"]["pending_essay_count"], 1)
        self.assertFalse(students["student-2"]["submitted"])
        self.assertIsNone(students["student-2"]["score"])

        detail = self.client.get(
            "/api/quizzes/quiz-published/results/student-1",
            headers=self.headers("teacher-1"),
        )
        self.assertEqual(detail.status_code, 200)
        self.assertEqual(detail.json()["questions"][0]["correct_answer"], "Mitochondria")
        self.assertEqual(detail.json()["questions"][1]["correctness"], "pending")
        self.assertEqual(detail.json()["questions"][1]["rubric"][0]["met"], None)

    def test_teacher_can_grade_essay_rubric_and_finalize_score(self):
        self.client.post(
            "/api/student/quizzes/quiz-published/submit",
            headers=self.headers("student-1"),
            json={
                "answers": [
                    {"question_id": 0, "answer": "Mitochondria"},
                    {"question_id": 1, "answer": "ATP stores usable energy."},
                ]
            },
        )
        response = self.client.put(
            "/api/quizzes/quiz-published/results/student-1/grade",
            headers=self.headers("teacher-1"),
            json={
                "essay_grades": [
                    {"question_id": 1, "rubric_scores": [True]},
                ]
            },
        )
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.json()["student"]["score"]["is_final"])
        self.assertEqual(response.json()["student"]["score"]["earned_points"], 2)
        self.assertEqual(response.json()["student"]["score"]["percentage"], 100)
        self.assertEqual(response.json()["questions"][1]["correctness"], "correct")

        listed = self.client.get(
            "/api/student/quizzes/quiz-published",
            headers=self.headers("student-1"),
        )
        self.assertEqual(listed.status_code, 404)
        student_quizzes = self.client.get(
            "/api/student/quizzes",
            headers=self.headers("student-1"),
        )
        self.assertEqual(student_quizzes.status_code, 200)
        self.assertNotIn("correct_answer", str(student_quizzes.json()))
        self.assertNotIn("earned_points", str(student_quizzes.json()))

    def test_identification_uses_normalized_exact_answer_matching(self):
        self.database.documents["quizzes"]["quiz-published"]["questions"] = [
            {
                "type": "identification",
                "prompt": "Name the energy-carrying molecule.",
                "correct_answer": "adenosine triphosphate",
                "accepted_alternatives": ["ATP"],
            }
        ]
        submitted = self.client.post(
            "/api/student/quizzes/quiz-published/submit",
            headers=self.headers("student-1"),
            json={
                "answers": [
                    {"question_id": 0, "answer": "  ADENOSINE   triphosphate "},
                ]
            },
        )
        self.assertEqual(submitted.status_code, 200)
        result = self.client.get(
            "/api/quizzes/quiz-published/results/student-1",
            headers=self.headers("teacher-1"),
        )
        self.assertEqual(result.status_code, 200)
        self.assertEqual(result.json()["questions"][0]["correctness"], "correct")

    def test_empty_class_has_zero_completion_and_closed_quizzes_remain_viewable(self):
        self.database.documents["class_memberships"]["membership-1"]["status"] = "inactive"
        self.database.documents["quizzes"]["quiz-published"]["closing_at"] = NOW - timedelta(hours=1)
        response = self.client.get(
            "/api/quizzes/quiz-published/results",
            headers=self.headers("teacher-1"),
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["total_students_assigned"], 0)
        self.assertEqual(response.json()["students_submitted"], 0)
        self.assertEqual(response.json()["completion_percentage"], 0)

    def test_zero_submissions_show_assigned_students_without_scores(self):
        response = self.client.get(
            "/api/quizzes/quiz-published/results",
            headers=self.headers("teacher-1"),
        )
        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["total_students_assigned"], 1)
        self.assertEqual(payload["students_submitted"], 0)
        self.assertEqual(payload["completion_percentage"], 0)
        self.assertFalse(payload["students"][0]["submitted"])
        self.assertIsNone(payload["students"][0]["score"])

    def test_results_require_quiz_owner_and_active_target_assignment(self):
        wrong_owner = self.client.get(
            "/api/quizzes/quiz-published/results",
            headers=self.headers("teacher-2"),
        )
        self.assertEqual(wrong_owner.status_code, 404)

        self.database.documents["class_teacher_assignments"]["assignment-1"]["status"] = "inactive"
        unauthorized_assignment = self.client.get(
            "/api/quizzes/quiz-published/results",
            headers=self.headers("teacher-1"),
        )
        self.assertEqual(unauthorized_assignment.status_code, 403)

    def test_results_require_active_teacher_account_and_matching_target_section(self):
        self.database.documents["users"]["teacher-1"]["status"] = "inactive"
        inactive_teacher = self.client.get(
            "/api/quizzes/quiz-published/results",
            headers=self.headers("teacher-1"),
        )
        self.assertEqual(inactive_teacher.status_code, 403)

        self.database.documents["users"]["teacher-1"]["status"] = "active"
        self.database.documents["quizzes"]["quiz-published"]["published_section"] = "Other"
        mismatched_section = self.client.get(
            "/api/quizzes/quiz-published/results",
            headers=self.headers("teacher-1"),
        )
        self.assertEqual(mismatched_section.status_code, 404)

    def test_student_cannot_access_teacher_results(self):
        response = self.client.get(
            "/api/quizzes/quiz-published/results",
            headers=self.headers("student-1"),
        )
        self.assertEqual(response.status_code, 403)


if __name__ == "__main__":
    unittest.main()
