from datetime import datetime
from typing import Annotated, Any, Literal, Union

from pydantic import (
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)

NonEmptyText = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, strict=True),
]

QuestionType = Literal["multiple_choice", "true_false", "identification", "essay"]
QuizDifficulty = Literal["easy", "medium", "hard"]
QuizDeliveryMode = Literal["assignment", "realtime"]
QuizAssessmentKind = Literal["official", "lesson_practice", "module_checkpoint"]
QUESTION_TYPES: tuple[QuestionType, ...] = (
    "multiple_choice",
    "true_false",
    "identification",
    "essay",
)
QuizDraftStatus = Literal["draft", "published"]
QuizAvailabilityStatus = Literal["scheduled", "open", "closed"]


class SourceEvidence(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    quote: NonEmptyText
    block_index: int | None = Field(default=None, ge=0)
    source_lesson_id: NonEmptyText | None = None
    context: str | None = None


class MultipleChoiceQuestion(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    type: Literal["multiple_choice"] = "multiple_choice"
    prompt: NonEmptyText
    points: int | None = Field(default=None, ge=1, le=1000)
    options: list[NonEmptyText] = Field(min_length=4, max_length=4)
    correct_answer: NonEmptyText
    explanation: NonEmptyText
    evidence: SourceEvidence

    @model_validator(mode="after")
    def validate_options_and_answer(self) -> "MultipleChoiceQuestion":
        cleaned_options = [opt.strip() for opt in self.options]
        # Check for exactly 4 unique options (case-insensitive check)
        unique_options = {opt.lower() for opt in cleaned_options}
        if len(unique_options) != 4:
            raise ValueError("Multiple-choice questions must have exactly 4 distinct options.")

        # Check correct answer matches one of the options exactly
        if self.correct_answer.strip() not in cleaned_options:
            raise ValueError(
                f"Correct answer '{self.correct_answer}' must be one of the provided options: {self.options}."
            )
        return self


class TrueFalseQuestion(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    type: Literal["true_false"] = "true_false"
    prompt: NonEmptyText
    points: int | None = Field(default=None, ge=1, le=1000)
    correct_answer: bool
    explanation: NonEmptyText
    evidence: SourceEvidence


class IdentificationQuestion(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    type: Literal["identification"] = "identification"
    prompt: NonEmptyText
    points: int | None = Field(default=None, ge=1, le=1000)
    correct_answer: NonEmptyText
    accepted_alternatives: list[NonEmptyText] = Field(default_factory=list)
    explanation: NonEmptyText
    evidence: SourceEvidence

    @model_validator(mode="after")
    def validate_identification(self) -> "IdentificationQuestion":
        # Ensure duplicates are not in accepted_alternatives
        alts = [alt.strip().lower() for alt in self.accepted_alternatives]
        if self.correct_answer.strip().lower() in alts:
            raise ValueError("Correct answer should not be duplicated in accepted_alternatives.")
        if len(alts) != len(set(alts)):
            raise ValueError("accepted_alternatives must not contain duplicates.")
        return self


class EssayQuestion(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    type: Literal["essay"] = "essay"
    prompt: NonEmptyText
    points: int | None = Field(default=None, ge=1, le=1000)
    rubric: list[NonEmptyText] = Field(min_length=1)
    sample_solution: NonEmptyText | None = None
    explanation: NonEmptyText
    evidence: SourceEvidence


GeneratedQuestion = Annotated[
    Union[
        MultipleChoiceQuestion,
        TrueFalseQuestion,
        IdentificationQuestion,
        EssayQuestion,
    ],
    Field(discriminator="type"),
]


class QuizGenerationRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    lesson_id: NonEmptyText
    question_counts: dict[QuestionType, int]
    instructions: str | None = None
    difficulty: QuizDifficulty = "medium"

    @field_validator("question_counts")
    @classmethod
    def validate_counts(cls, counts: dict[QuestionType, int]) -> dict[QuestionType, int]:
        if not counts:
            raise ValueError("At least one question type count must be requested.")
        total = 0
        for q_type, count in counts.items():
            if count < 0:
                raise ValueError(f"Count for '{q_type}' cannot be negative.")
            total += count
        if total < 1:
            raise ValueError("At least one question must be requested.")
        if total > 50:
            raise ValueError("Cannot request more than 50 questions per generation batch.")
        return counts

    @property
    def total_questions(self) -> int:
        return sum(self.question_counts.values())


class GenerateQuizRequestBody(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    question_counts: dict[QuestionType, int]
    instructions: str | None = None
    difficulty: QuizDifficulty = "medium"
    draft_id: NonEmptyText | None = None
    source_lesson_ids: list[NonEmptyText] | None = Field(
        default=None, min_length=1, max_length=20
    )
    source_module_id: NonEmptyText | None = None
    max_attempts: int | None = Field(default=2, ge=1, le=5)

    @model_validator(mode="after")
    def validate_sources(self) -> "GenerateQuizRequestBody":
        if self.source_lesson_ids is not None:
            if len(set(self.source_lesson_ids)) != len(self.source_lesson_ids):
                raise ValueError("Source lesson IDs must not contain duplicates.")
            if self.source_module_id is not None:
                raise ValueError(
                    "Choose either a source module or explicit source lessons."
                )
        return self

    @field_validator("question_counts")
    @classmethod
    def validate_counts(cls, counts: dict[QuestionType, int]) -> dict[QuestionType, int]:
        if not counts:
            raise ValueError("At least one question type count must be requested.")
        total = 0
        for q_type, count in counts.items():
            if count < 0:
                raise ValueError(f"Count for '{q_type}' cannot be negative.")
            total += count
        if total < 1:
            raise ValueError("At least one question must be requested.")
        if total > 50:
            raise ValueError("Cannot request more than 50 questions per generation batch.")
        return counts

    @property
    def total_questions(self) -> int:
        return sum(self.question_counts.values())


ValidationStatus = Literal["passed", "failed", "needs_review"]


class ValidationIssue(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    severity: Literal["error", "warning"]
    stage: Literal["schema", "grounding", "correctness"]
    message: NonEmptyText
    question_index: int | None = Field(default=None, ge=0)


class QuestionValidationReport(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    question_index: int = Field(ge=0)
    status: ValidationStatus = "passed"
    schema_valid: bool = True
    quote_valid: bool = True
    block_reference_valid: bool = True
    evidence_supported: ValidationStatus = "passed"
    answer_correct: ValidationStatus = "passed"
    grounding_passed: bool
    correctness_passed: bool
    issues: list[ValidationIssue] = Field(default_factory=list)


class QuizValidationReport(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    status: ValidationStatus = "passed"
    is_valid: bool
    grounding_passed: bool
    correctness_passed: bool
    question_reports: list[QuestionValidationReport] = Field(default_factory=list)
    general_issues: list[ValidationIssue] = Field(default_factory=list)


class QuestionRegenerateRequest(BaseModel):
    """Ask the AI for one replacement question (plan §5.2)."""

    model_config = ConfigDict(extra="forbid")

    question_type: QuestionType
    # Prompts of the quiz's other questions, so the new one is different.
    existing_prompts: list[str] = Field(default_factory=list, max_length=50)
    instructions: str | None = Field(default=None, max_length=1000)


class QuestionRegenerateResponse(BaseModel):
    """The replacement is not saved; the teacher reviews it and saves the draft."""

    question: GeneratedQuestion
    question_index: int


class GeneratedQuiz(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    title: NonEmptyText
    topic: NonEmptyText
    lesson_id: NonEmptyText
    questions: list[GeneratedQuestion] = Field(min_length=1)


class QuizDraft(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    id: NonEmptyText
    lesson_id: NonEmptyText
    source_lesson_ids: list[NonEmptyText] = Field(
        default_factory=list, max_length=20
    )
    source_module_id: NonEmptyText | None = None
    class_id: NonEmptyText
    subject_id: NonEmptyText
    teacher_id: NonEmptyText
    title: NonEmptyText
    assessment_kind: QuizAssessmentKind = "official"
    formative_version: int = Field(default=1, ge=1)
    description: str | None = None
    student_instructions: str | None = None
    delivery_mode: QuizDeliveryMode = "assignment"
    time_limit_minutes: int | None = Field(default=None, ge=1)
    passing_score_percentage: int = Field(default=70, ge=0, le=100)
    max_attempts: int = Field(default=1, ge=1, le=5)
    difficulty: QuizDifficulty = "medium"
    results_released: bool = False
    answer_key_released: bool = False
    question_timer_seconds: int = Field(default=20, ge=5, le=300)
    max_participants: int | None = Field(default=None, ge=1)
    randomize_questions: bool = False
    randomize_answers: bool = False
    display_leaderboard: bool = False
    show_correct_answers: bool = False
    allow_late_joining: bool = False
    auto_advance: bool = False
    opening_at: AwareDatetime | None = None
    closing_at: AwareDatetime | None = None
    status: QuizDraftStatus = "draft"
    questions: list[GeneratedQuestion] = Field(default_factory=list)
    validation_report: QuizValidationReport | None = None
    model_id: NonEmptyText | None = None
    created_at: AwareDatetime
    updated_at: AwareDatetime
    published_at: AwareDatetime | None = None
    published_title: NonEmptyText | None = None
    published_description: str | None = None
    target_class_id: NonEmptyText | None = None
    # Every section the quiz is published to; target_class_id is the primary.
    target_class_ids: list[NonEmptyText] = Field(default_factory=list)
    published_grade_level: NonEmptyText | None = None
    published_section: NonEmptyText | None = None
    published_by: NonEmptyText | None = None
    availability_status: QuizAvailabilityStatus | None = None


class QuizDraftUpdateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    title: NonEmptyText | None = None
    description: str | None = None
    student_instructions: str | None = None
    delivery_mode: QuizDeliveryMode | None = None
    time_limit_minutes: int | None = Field(default=None, ge=1)
    passing_score_percentage: int | None = Field(default=None, ge=0, le=100)
    max_attempts: int | None = Field(default=None, ge=1, le=5)
    difficulty: QuizDifficulty | None = None
    question_timer_seconds: int | None = Field(default=None, ge=5, le=300)
    max_participants: int | None = Field(default=None, ge=1)
    randomize_questions: bool | None = None
    randomize_answers: bool | None = None
    display_leaderboard: bool | None = None
    show_correct_answers: bool | None = None
    allow_late_joining: bool | None = None
    auto_advance: bool | None = None
    opening_at: AwareDatetime | None = None
    closing_at: AwareDatetime | None = None
    questions: list[GeneratedQuestion] | None = None

    @field_validator("opening_at", "closing_at", mode="before")
    @classmethod
    def parse_datetime_string(cls, value: Any) -> Any:
        """Allow ISO 8601 JSON strings while retaining aware-datetime validation."""
        if value is None or isinstance(value, datetime):
            return value
        if not isinstance(value, str):
            return value

        try:
            parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError as exc:
            raise ValueError("Datetime must be a valid ISO 8601 value.") from exc

        if parsed.tzinfo is None or parsed.utcoffset() is None:
            raise ValueError("Datetime must include a timezone offset.")
        return parsed


class QuizDraftCreateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    lesson_id: NonEmptyText
    title: NonEmptyText
    assessment_kind: Literal["official", "module_checkpoint"] = "official"
    description: str | None = None
    student_instructions: str | None = None
    delivery_mode: QuizDeliveryMode = "assignment"
    time_limit_minutes: int | None = Field(default=None, ge=1)
    passing_score_percentage: int = Field(default=70, ge=0, le=100)
    max_attempts: int = Field(default=1, ge=1, le=5)
    question_timer_seconds: int = Field(default=20, ge=5, le=300)
    max_participants: int | None = Field(default=None, ge=1)
    randomize_questions: bool = False
    randomize_answers: bool = False
    display_leaderboard: bool = False
    show_correct_answers: bool = False
    allow_late_joining: bool = False
    auto_advance: bool = False


class QuizResultVisibilityUpdateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    results_released: bool
    answer_key_released: bool

    @model_validator(mode="after")
    def validate_answer_key_release(self) -> "QuizResultVisibilityUpdateRequest":
        if self.answer_key_released and not self.results_released:
            raise ValueError("Answer keys can only be released with quiz results.")
        return self


class PublishQuizRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    title: NonEmptyText
    description: str | None = None
    target_class_id: NonEmptyText
    # Optional extra sections; target_class_id is always included.
    target_class_ids: list[NonEmptyText] | None = None
    opening_at: AwareDatetime
    closing_at: AwareDatetime

    @field_validator("opening_at", "closing_at", mode="before")
    @classmethod
    def parse_datetime_string(cls, value: Any) -> Any:
        if isinstance(value, datetime):
            return value
        if not isinstance(value, str):
            return value
        try:
            parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError as exc:
            raise ValueError("Datetime must be a valid ISO 8601 value.") from exc
        if parsed.tzinfo is None or parsed.utcoffset() is None:
            raise ValueError("Datetime must include a timezone offset.")
        return parsed

    @model_validator(mode="after")
    def validate_schedule(self) -> "PublishQuizRequest":
        if self.opening_at >= self.closing_at:
            raise ValueError("Opening time must be earlier than closing time.")
        return self


class GenerationErrorDetail(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    error_code: NonEmptyText
    message: NonEmptyText
    stage: Literal[
        "extraction",
        "prompt",
        "provider",
        "parsing",
        "grounding",
        "correctness",
        "persistence",
    ]
    details: dict[str, Any] = Field(default_factory=dict)
    retryable: bool = False


class OrchestrationResult(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    success: bool
    quiz: GeneratedQuiz | None = None
    validation_report: QuizValidationReport | None = None
    attempts: int = Field(ge=1)
    model: str | None = None
    duration_ms: float | None = None
    prompt_tokens: int | None = None
    completion_tokens: int | None = None
    error_message: str | None = None


# ---------------------------------------------------------------------------
# Structured-output JSON schema shared by quiz-generation providers.
# ---------------------------------------------------------------------------

_EVIDENCE_SCHEMA: dict = {
    "type": "object",
    "properties": {
        "evidence_id": {"type": "string"},
    },
    "required": ["evidence_id"],
}

_QUESTION_TYPE_ENUM = list(QUESTION_TYPES)

_MC_QUESTION_SCHEMA: dict = {
    "type": "object",
    "properties": {
        "type": {"type": "string", "enum": ["multiple_choice"]},
        "prompt": {"type": "string"},
        "options": {
            "type": "array",
            "items": {"type": "string"},
            "minItems": 4,
            "maxItems": 4,
        },
        "correct_option_index": {
            "type": "integer",
            "minimum": 0,
            "maximum": 3,
        },
        "explanation": {"type": "string"},
        "evidence": _EVIDENCE_SCHEMA,
    },
    "required": [
        "type",
        "prompt",
        "options",
        "correct_option_index",
        "explanation",
        "evidence",
    ],
}

_TF_QUESTION_SCHEMA: dict = {
    "type": "object",
    "properties": {
        "type": {"type": "string", "enum": ["true_false"]},
        "prompt": {"type": "string"},
        "correct_answer": {"type": "boolean"},
        "explanation": {"type": "string"},
        "evidence": _EVIDENCE_SCHEMA,
    },
    "required": ["type", "prompt", "correct_answer", "explanation", "evidence"],
}

_IDENT_QUESTION_SCHEMA: dict = {
    "type": "object",
    "properties": {
        "type": {"type": "string", "enum": ["identification"]},
        "prompt": {"type": "string"},
        "correct_answer": {"type": "string"},
        "accepted_alternatives": {"type": "array", "items": {"type": "string"}},
        "explanation": {"type": "string"},
        "evidence": _EVIDENCE_SCHEMA,
    },
    "required": ["type", "prompt", "correct_answer", "explanation", "evidence"],
}

_ESSAY_QUESTION_SCHEMA: dict = {
    "type": "object",
    "properties": {
        "type": {"type": "string", "enum": ["essay"]},
        "prompt": {"type": "string"},
        "rubric": {"type": "array", "items": {"type": "string"}},
        "sample_solution": {"type": "string"},
        "explanation": {"type": "string"},
        "evidence": _EVIDENCE_SCHEMA,
    },
    "required": ["type", "prompt", "rubric", "explanation", "evidence"],
}


def build_quiz_response_schema(
    question_counts: dict[QuestionType, int],
) -> dict:
    """
    Returns the JSON schema passed to the configured structured-output provider.

    The schema describes the quiz response envelope (``title``, ``topic``,
    ``questions``) and gives each question type its own array with an exact
    requested length. Every question object requires an explicit ``type``
    field restricted to its array's type and an ``evidence_id`` selected from
    the lesson passages shown in the prompt.

    Question types are inlined, and optional question fields
    (``accepted_alternatives`` and ``sample_solution``) are intentionally left
    non-required so valid outputs are not rejected.
    """
    question_schemas = {
        "multiple_choice": _MC_QUESTION_SCHEMA,
        "true_false": _TF_QUESTION_SCHEMA,
        "identification": _IDENT_QUESTION_SCHEMA,
        "essay": _ESSAY_QUESTION_SCHEMA,
    }

    return {
        "type": "object",
        "properties": {
            "title": {"type": "string"},
            "topic": {"type": "string"},
            "questions": {
                "type": "object",
                "properties": {
                    question_type: {
                        "type": "array",
                        "items": question_schemas[question_type],
                        "minItems": question_counts.get(question_type, 0),
                        "maxItems": question_counts.get(question_type, 0),
                    }
                    for question_type in QUESTION_TYPES
                },
                "required": list(QUESTION_TYPES),
                "additionalProperties": False,
            },
        },
        "required": ["title", "topic", "questions"],
    }
