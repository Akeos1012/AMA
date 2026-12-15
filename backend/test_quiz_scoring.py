import unittest

from pydantic import ValidationError

from app.db.models import Quiz
from app.models.generation import MultipleChoiceQuestion, SourceEvidence
from app.services.grading_service import _quiz_max_points
from app.services.quiz_results_service import _score_attempt
from app.services.quiz_scoring import question_points, realtime_question_score
from app.services.student_quiz_service import _student_question


class QuizScoringTests(unittest.TestCase):
    def test_explicit_points_weight_objective_and_essay_scores(self):
        quiz_data = {
            "passing_score_percentage": 70,
            "questions": [
                {
                    "type": "multiple_choice",
                    "prompt": "Choose the answer.",
                    "options": ["A", "B", "C", "D"],
                    "correct_answer": "A",
                    "points": 3,
                },
                {
                    "type": "essay",
                    "prompt": "Explain the idea.",
                    "rubric": ["First criterion", "Second criterion"],
                    "points": 4,
                },
            ],
        }
        attempt = {
            "answers": [
                {"question_id": 0, "answer": "A"},
                {"question_id": 1, "answer": "A supported explanation"},
            ],
            "essay_grades": {"1": [True, False]},
        }

        summary, questions = _score_attempt(
            quiz_data,
            attempt,
            student_uid="student-1",
            student_name="Student One",
        )

        self.assertEqual(summary.score.earned_points, 5.0)
        self.assertEqual(summary.score.possible_points, 7.0)
        self.assertEqual(summary.score.percentage, 71.43)
        self.assertEqual(
            [(item.earned_points, item.possible_points) for item in questions],
            [(3.0, 3.0), (2.0, 4.0)],
        )

    def test_legacy_question_points_preserve_previous_defaults(self):
        self.assertEqual(question_points({"type": "multiple_choice"}), 1)
        self.assertEqual(
            question_points({"type": "essay", "rubric": ["A", "B", "C"]}),
            3,
        )

        quiz = Quiz(
            id="quiz-1",
            lesson_id="lesson-1",
            class_id="class-1",
            subject_id="subject-1",
            teacher_id="teacher-1",
            title="Legacy quiz",
            questions=[
                {"type": "multiple_choice"},
                {"type": "essay", "rubric": ["A", "B", "C"]},
            ],
        )
        self.assertEqual(_quiz_max_points(quiz), 4.0)

    def test_student_question_includes_weight_without_answer_key(self):
        question = {
            "type": "multiple_choice",
            "prompt": "Choose the answer.",
            "options": ["A", "B", "C", "D"],
            "correct_answer": "A",
            "points": 3,
        }

        payload = _student_question(question, 0)

        self.assertEqual(payload["points"], 3)
        self.assertNotIn("correct_answer", payload)

    def test_rejects_invalid_question_points(self):
        for value in (0, 1001, True, 1.5):
            with self.subTest(value=value):
                with self.assertRaises(ValueError):
                    question_points({"type": "multiple_choice", "points": value})

        with self.assertRaises(ValidationError):
            MultipleChoiceQuestion(
                prompt="Choose the answer.",
                points=1001,
                options=["A", "B", "C", "D"],
                correct_answer="A",
                explanation="The lesson supports A.",
                evidence=SourceEvidence(quote="The lesson states A."),
            )

    def test_realtime_score_uses_question_points_and_retains_speed_factor(self):
        self.assertEqual(
            realtime_question_score({"type": "multiple_choice", "points": 3}, 5000, 20000),
            2250,
        )
        self.assertEqual(
            realtime_question_score({"type": "multiple_choice"}, 5000, 20000),
            750,
        )


if __name__ == "__main__":
    unittest.main()
