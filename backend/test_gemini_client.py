import json
import unittest
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from google.genai.errors import APIError

from app.ai.client import (
    LLMMalformedResponseError,
    LLMProviderError,
    LLMTimeoutError,
)
from app.ai.gemini_client import GeminiClient
from app.extraction.lesson_text import ExtractedLessonContent, ExtractedPassage
from app.models.generation import QuizGenerationRequest, build_quiz_response_schema
from app.services.quiz_generation_service import QuizGenerationService


class TestGeminiClient(unittest.TestCase):
    def create_client(self):
        client_constructor = patch("app.ai.gemini_client.genai.Client")
        sdk_constructor = client_constructor.start()
        self.addCleanup(client_constructor.stop)
        sdk_client = MagicMock()
        sdk_constructor.return_value = sdk_client
        return GeminiClient(
            api_key="unit-test-key",
            model="test-gemini-model",
            timeout_seconds=3,
        ), sdk_client

    def test_structured_quiz_generation_uses_current_schema(self):
        lesson = ExtractedLessonContent(
            lesson_id="lesson-gemini",
            title="Cell Energetics",
            topic="Biology",
            passages=[
                ExtractedPassage(
                    block_index=0,
                    block_type="paragraph",
                    text="Mitochondria generate chemical energy in the form of ATP.",
                )
            ],
            full_text="Mitochondria generate chemical energy in the form of ATP.",
            word_count=9,
        )
        request = QuizGenerationRequest(
            lesson_id="lesson-gemini",
            question_counts={"multiple_choice": 1},
        )
        payload = {
            "title": "Cell Energetics Quiz",
            "topic": "Biology",
            "questions": {
                "multiple_choice": [
                    {
                        "type": "multiple_choice",
                        "prompt": "Which organelle generates ATP?",
                        "options": ["Mitochondria", "Ribosome", "Nucleus", "Vacuole"],
                        "correct_option_index": 0,
                        "explanation": "Mitochondria generate ATP.",
                        "evidence": {"evidence_id": "lesson:lesson-gemini:block:0"},
                    }
                ],
                "true_false": [],
                "identification": [],
                "essay": [],
            },
        }
        client, sdk_client = self.create_client()
        sdk_client.models.generate_content.return_value = SimpleNamespace(
            text=json.dumps(payload),
            model_version="test-gemini-model",
            usage_metadata=SimpleNamespace(
                prompt_token_count=12,
                candidates_token_count=34,
            ),
        )

        result = QuizGenerationService(client).generate_quiz(lesson, request)

        call = sdk_client.models.generate_content.call_args.kwargs
        self.assertEqual(
            call["config"].response_json_schema,
            build_quiz_response_schema(request.question_counts),
        )
        self.assertEqual(call["config"].response_mime_type, "application/json")
        self.assertEqual(result.model, "test-gemini-model")
        self.assertEqual(result.quiz.questions[0].correct_answer, "Mitochondria")
        self.assertEqual(result.prompt_tokens, 12)
        self.assertEqual(result.completion_tokens, 34)

    def test_malformed_json_raises_malformed_response_error(self):
        client, sdk_client = self.create_client()
        sdk_client.models.generate_content.return_value = SimpleNamespace(
            text="not valid JSON",
            model_version="test-gemini-model",
            usage_metadata=None,
        )

        with self.assertRaises(LLMMalformedResponseError):
            client.generate_structured("Generate a quiz", schema={})

    def test_provider_error_is_sanitized_and_retryability_is_preserved(self):
        client, sdk_client = self.create_client()
        sdk_client.models.generate_content.side_effect = APIError(
            503,
            {"error": {"message": "sensitive provider response"}},
        )

        with self.assertRaises(LLMProviderError) as raised:
            client.generate_structured("Generate a quiz")

        self.assertTrue(raised.exception.retryable)
        self.assertEqual(raised.exception.details["status_code"], 503)
        self.assertNotIn("sensitive provider response", str(raised.exception))

    def test_timeout_is_mapped_to_retryable_timeout_error(self):
        client, sdk_client = self.create_client()
        sdk_client.models.generate_content.side_effect = TimeoutError(
            "sensitive timeout details"
        )

        with self.assertRaises(LLMTimeoutError) as raised:
            client.generate_structured("Generate a quiz")

        self.assertTrue(raised.exception.retryable)
        self.assertNotIn("sensitive timeout details", str(raised.exception))


if __name__ == "__main__":
    unittest.main()
