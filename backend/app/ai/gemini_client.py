import json
import os
import re
import time
from typing import Any

from google import genai
from google.genai import types
from google.genai.errors import APIError

from app.ai.client import (
    BaseLLMClient,
    LLMConnectionError,
    LLMMalformedResponseError,
    LLMModelNotFoundError,
    LLMProviderError,
    LLMResponse,
    LLMTimeoutError,
)


DEFAULT_GEMINI_MODEL = os.getenv("GEMINI_MODEL", "gemini-3.1-flash-lite")
DEFAULT_LLM_TIMEOUT = float(os.getenv("LLM_TIMEOUT_SECONDS", "120.0"))


class GeminiClient(BaseLLMClient):
    """Google Gemini adapter for structured JSON generation."""

    def __init__(
        self,
        api_key: str | None = None,
        model: str | None = None,
        timeout_seconds: float | None = None,
        max_retries: int = 2,
    ):
        self.api_key = api_key or os.getenv("GEMINI_API_KEY")
        self.model = model or DEFAULT_GEMINI_MODEL
        self.timeout_seconds = (
            timeout_seconds
            if timeout_seconds is not None
            else DEFAULT_LLM_TIMEOUT
        )
        self.max_retries = max(0, max_retries)

        if not self.api_key:
            raise LLMProviderError(
                "GEMINI_API_KEY is not configured.",
                details={"configuration": "missing_api_key"},
            )

        self.client = genai.Client(
            api_key=self.api_key,
            http_options=types.HttpOptions(
                timeout=int(self.timeout_seconds * 1000),
                retry_options=types.HttpRetryOptions(attempts=1),
            ),
        )

    @staticmethod
    def _strip_markdown_fences(text: str) -> str:
        trimmed = text.strip()
        match = re.search(
            r"^```(?:json)?\s*\n?(.*?)\n?```$",
            trimmed,
            re.DOTALL | re.IGNORECASE,
        )
        return match.group(1).strip() if match else trimmed

    def generate_structured(
        self,
        prompt: str,
        system_instruction: str | None = None,
        schema: dict[str, Any] | None = None,
        temperature: float = 0.2,
    ) -> LLMResponse:
        config = types.GenerateContentConfig(
            system_instruction=(
                system_instruction.strip()
                if system_instruction and system_instruction.strip()
                else None
            ),
            temperature=temperature,
            response_mime_type="application/json",
            response_json_schema=schema,
        )

        last_error: Exception | None = None

        for attempt in range(1, self.max_retries + 2):
            started_at = time.perf_counter()

            try:
                response = self.client.models.generate_content(
                    model=self.model,
                    contents=prompt,
                    config=config,
                )

                raw_text = getattr(response, "text", None)

                if not isinstance(raw_text, str) or not raw_text.strip():
                    raise LLMMalformedResponseError(
                        "Gemini returned an empty response.",
                        details={"model": self.model},
                    )

                cleaned_text = self._strip_markdown_fences(raw_text)

                try:
                    parsed_json = json.loads(cleaned_text)
                except json.JSONDecodeError as exc:
                    raise LLMMalformedResponseError(
                        "Gemini returned malformed JSON.",
                        details={
                            "error": str(exc),
                            "model": self.model,
                        },
                    ) from exc

                if not isinstance(parsed_json, (dict, list)):
                    raise LLMMalformedResponseError(
                        "Gemini returned JSON with an unsupported root type.",
                        details={"model": self.model},
                    )

                usage = getattr(response, "usage_metadata", None)
                duration_ms = (time.perf_counter() - started_at) * 1000

                return LLMResponse(
                    raw_text=raw_text,
                    parsed_json=parsed_json,
                    model=str(
                        getattr(response, "model_version", None) or self.model
                    ),
                    duration_ms=duration_ms,
                    prompt_tokens=getattr(usage, "prompt_token_count", None),
                    completion_tokens=getattr(
                        usage, "candidates_token_count", None
                    ),
                )

            except (LLMProviderError, LLMMalformedResponseError):
                raise

            except APIError as exc:
                code = getattr(exc, "code", None)
                details = {
                    "status_code": code,
                    "model": self.model,
                    "attempt": attempt,
                }

                if code == 404:
                    raise LLMModelNotFoundError(
                        f"Gemini model '{self.model}' was not found.",
                        details=details,
                    ) from exc

                retryable = code in (408, 429) or (
                    isinstance(code, int) and code >= 500
                )

                last_error = LLMProviderError(
                    f"Gemini API request failed with status {code}.",
                    details=details,
                    retryable=retryable,
                )

                if retryable and attempt <= self.max_retries:
                    time.sleep(0.5 * attempt)
                    continue

                raise last_error from exc

            except Exception as exc:
                error_name = type(exc).__name__
                details = {
                    "error_type": error_name,
                    "model": self.model,
                    "attempt": attempt,
                }
                normalized_error_name = error_name.casefold()

                if "timeout" in normalized_error_name:
                    last_error = LLMTimeoutError(
                        f"Gemini request timed out after {self.timeout_seconds}s.",
                        details=details,
                    )
                elif any(
                    name in normalized_error_name
                    for name in ("connect", "connection", "network", "transport")
                ):
                    last_error = LLMConnectionError(
                        "Could not connect to the Gemini API.",
                        details=details,
                    )
                else:
                    raise LLMProviderError(
                        "Gemini generation failed due to a provider error.",
                        details=details,
                    ) from exc

                if attempt <= self.max_retries:
                    time.sleep(0.5 * attempt)
                    continue

                raise last_error from exc

        if last_error:
            raise last_error

        raise LLMProviderError(
            "Gemini generation failed after exhausting retries.",
            retryable=True,
        )
