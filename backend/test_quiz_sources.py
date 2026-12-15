import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

from fastapi import HTTPException
from pydantic import ValidationError

from app.extraction.lesson_text import (
    combine_extracted_lessons,
    evidence_id_for_extracted_passage,
    extract_lesson_text,
)
from app.models.generation import (
    GenerateQuizRequestBody,
    GeneratedQuiz,
    MultipleChoiceQuestion,
    OrchestrationResult,
    QuestionValidationReport,
    QuizValidationReport,
    SourceEvidence,
    TrueFalseQuestion,
)
from app.services.lesson_quiz_service import (
    _extract_quiz_source_text,
    _resolve_generation_source_ids,
    generate_quiz_for_lesson,
)
from app.validation.source_grounding import SourceGroundingValidator


def lesson_data(lesson_id: str, *, module_id: str | None = None) -> dict:
    return {
        "id": lesson_id,
        "teacher_id": "teacher-1",
        "class_id": "class-1",
        "subject_id": "subject-1",
        "module_id": module_id,
        "title": f"Lesson {lesson_id}",
        "topic": "Cell energy",
        "learning_objectives": [f"Objective for {lesson_id}"],
        "content": {
            "blocks": [
                {
                    "type": "paragraph",
                    "text": (
                        f"ATP transfers usable energy between cellular processes in "
                        f"{lesson_id}. Students can explain how this energy supports "
                        "growth, repair, movement, and many other activities."
                    ),
                }
            ]
        },
    }


class QuizSourceTests(unittest.TestCase):
    def test_combined_sources_keep_lesson_scoped_evidence_ids(self):
        first = extract_lesson_text(lesson_data("lesson-1"), lesson_id="lesson-1")
        second = extract_lesson_text(lesson_data("lesson-2"), lesson_id="lesson-2")
        combined = combine_extracted_lessons([first, second])

        first_passage = combined.get_passage_by_index(0, "lesson-1")
        second_passage = combined.get_passage_by_index(0, "lesson-2")
        self.assertIsNotNone(first_passage)
        self.assertIsNotNone(second_passage)
        self.assertNotEqual(
            evidence_id_for_extracted_passage(combined, first_passage),
            evidence_id_for_extracted_passage(combined, second_passage),
        )

        question = TrueFalseQuestion(
            prompt="ATP transfers usable energy between cellular processes.",
            correct_answer=True,
            explanation="The lesson says ATP transfers usable energy.",
            evidence=SourceEvidence(
                quote=second_passage.text,
                block_index=second_passage.block_index,
                source_lesson_id="lesson-2",
            ),
        )
        quote_valid, block_valid, status, _ = (
            SourceGroundingValidator().validate_question_grounding(
                question, 0, combined
            )
        )
        self.assertTrue(quote_valid)
        self.assertTrue(block_valid)
        self.assertEqual(status, "passed")

    def test_source_lessons_must_be_assigned_to_the_quiz_class(self):
        primary = lesson_data("lesson-1")
        other = lesson_data("lesson-2")
        with (
            patch(
                "app.services.lesson_quiz_service.teacher_can_manage_lesson",
                return_value=True,
            ),
            patch(
                "app.services.lesson_quiz_service.get_sections",
                side_effect=lambda _session, _kind, owner_id, fallback: (
                    ["class-2"] if owner_id == "lesson-2" else [fallback]
                ),
            ),
            patch(
                "app.services.lesson_quiz_service.lesson_snapshot",
                return_value=(None, other),
            ),
        ):
            with self.assertRaises(HTTPException) as raised:
                _extract_quiz_source_text(
                    Mock(),
                    "lesson-1",
                    primary,
                    "teacher-1",
                    ["lesson-1", "lesson-2"],
                )
        self.assertEqual(raised.exception.status_code, 422)

    def test_module_source_resolves_only_lessons_assigned_to_selected_class(self):
        primary = lesson_data("lesson-1", module_id="module-1")
        module_lessons = [
            SimpleNamespace(id="lesson-1", class_id="class-1"),
            SimpleNamespace(id="lesson-2", class_id="class-1"),
            SimpleNamespace(id="lesson-other-class", class_id="class-2"),
        ]
        session = Mock()
        session.exec.return_value.all.return_value = module_lessons
        body = GenerateQuizRequestBody(
            question_counts={"multiple_choice": 1},
            source_module_id="module-1",
        )
        with (
            patch(
                "app.services.lesson_quiz_service.module_service.get_teacher_module",
                return_value=SimpleNamespace(
                    id="module-1",
                    subject_id="subject-1",
                    class_id="class-1",
                ),
            ),
            patch(
                "app.services.lesson_quiz_service.get_sections",
                side_effect=lambda _session, kind, owner_id, fallback: (
                    ["class-2"] if owner_id == "lesson-other-class" else [fallback]
                ),
            ),
        ):
            source_ids, source_module_id = _resolve_generation_source_ids(
                session,
                "lesson-1",
                primary,
                "teacher-1",
                body,
            )

        self.assertEqual(source_ids, ["lesson-1", "lesson-2"])
        self.assertEqual(source_module_id, "module-1")

    def test_source_request_rejects_duplicate_or_ambiguous_sources(self):
        with self.assertRaises(ValidationError):
            GenerateQuizRequestBody(
                question_counts={"multiple_choice": 1},
                source_lesson_ids=["lesson-1", "lesson-1"],
            )
        with self.assertRaises(ValidationError):
            GenerateQuizRequestBody(
                question_counts={"multiple_choice": 1},
                source_lesson_ids=["lesson-1"],
                source_module_id="module-1",
            )
        with self.assertRaises(ValidationError):
            GenerateQuizRequestBody(
                question_counts={"multiple_choice": 1},
                source_lesson_ids=[f"lesson-{index}" for index in range(21)],
            )

    def test_generation_persists_source_lesson_ids_with_evidence(self):
        primary = lesson_data("lesson-1")
        additional = lesson_data("lesson-2")
        evidence_quote = additional["content"]["blocks"][0]["text"]
        question = MultipleChoiceQuestion(
            prompt="What transfers usable energy between cellular processes?",
            options=["ATP", "DNA", "RNA", "Water"],
            correct_answer="ATP",
            explanation="ATP transfers usable energy between cellular processes.",
            evidence=SourceEvidence(
                quote=evidence_quote,
                block_index=0,
                source_lesson_id="lesson-2",
            ),
        )
        generated_quiz = GeneratedQuiz(
            title="Cell Energy",
            topic="Cell energy",
            lesson_id="lesson-1",
            questions=[question],
        )
        validation_report = QuizValidationReport(
            is_valid=True,
            grounding_passed=True,
            correctness_passed=True,
            question_reports=[
                QuestionValidationReport(
                    question_index=0,
                    grounding_passed=True,
                    correctness_passed=True,
                )
            ],
        )
        orchestrator = Mock()
        orchestrator.orchestrate_generation.return_value = OrchestrationResult(
            success=True,
            quiz=generated_quiz,
            validation_report=validation_report,
            attempts=1,
            model="test-model",
        )
        session = Mock()
        body = GenerateQuizRequestBody(
            question_counts={"multiple_choice": 1},
            source_lesson_ids=["lesson-1", "lesson-2"],
        )

        with (
            patch(
                "app.services.lesson_quiz_service.teacher_can_manage_lesson",
                return_value=True,
            ),
            patch(
                "app.services.lesson_quiz_service.get_sections",
                return_value=["class-1"],
            ),
            patch(
                "app.services.lesson_quiz_service.lesson_snapshot",
                return_value=(None, additional),
            ),
        ):
            result = generate_quiz_for_lesson(
                session,
                "lesson-1",
                primary,
                "teacher-1",
                body,
                orchestrator,
            )

        stored_quiz = session.add.call_args.args[0]
        self.assertEqual(stored_quiz.source_lesson_ids, ["lesson-1", "lesson-2"])
        self.assertIsNone(stored_quiz.source_module_id)
        self.assertEqual(result.source_lesson_ids, ["lesson-1", "lesson-2"])
        self.assertEqual(
            result.questions[0].evidence.source_lesson_id,
            "lesson-2",
        )


if __name__ == "__main__":
    unittest.main()
