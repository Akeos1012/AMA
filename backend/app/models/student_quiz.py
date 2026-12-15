from typing import Annotated, Any, Literal, Union

from pydantic import (
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    field_validator,
)


NonEmptyText = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, strict=True),
]


class StudentMultipleChoiceQuestion(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    id: int = Field(ge=0)
    type: Literal["multiple_choice"]
    prompt: NonEmptyText
    points: int = Field(default=1, ge=1, le=1000)
    options: list[NonEmptyText] = Field(min_length=4, max_length=4)


class StudentTrueFalseQuestion(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    id: int = Field(ge=0)
    type: Literal["true_false"]
    prompt: NonEmptyText
    points: int = Field(default=1, ge=1, le=1000)


class StudentIdentificationQuestion(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    id: int = Field(ge=0)
    type: Literal["identification"]
    prompt: NonEmptyText
    points: int = Field(default=1, ge=1, le=1000)


class StudentEssayQuestion(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    id: int = Field(ge=0)
    type: Literal["essay"]
    prompt: NonEmptyText
    points: int = Field(default=1, ge=1, le=1000)


StudentQuizQuestion = Annotated[
    Union[
        StudentMultipleChoiceQuestion,
        StudentTrueFalseQuestion,
        StudentIdentificationQuestion,
        StudentEssayQuestion,
    ],
    Field(discriminator="type"),
]


class StudentQuizResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    id: NonEmptyText
    lesson_id: NonEmptyText
    subject_id: NonEmptyText
    assessment_kind: Literal["official", "lesson_practice", "module_checkpoint"] = "official"
    source_module_id: NonEmptyText | None = None
    formative_version: int = Field(default=1, ge=1)
    title: NonEmptyText
    description: str | None = None
    student_instructions: str | None = None
    time_limit_minutes: int | None = Field(default=None, ge=1)
    passing_score_percentage: int = Field(default=70, ge=0, le=100)
    time_remaining_seconds: int | None = Field(default=None, ge=0)
    attempt_id: NonEmptyText | None = None
    attempt_number: int = Field(default=1, ge=1)
    saved_answers: list[dict[str, Any]] = Field(default_factory=list)
    opening_at: AwareDatetime | None = None
    closing_at: AwareDatetime | None = None
    grade_level: str | None = None
    section: str | None = None
    questions: list[StudentQuizQuestion] = Field(min_length=1)


class StudentQuizListResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    id: NonEmptyText
    title: NonEmptyText
    assessment_kind: Literal["official", "lesson_practice", "module_checkpoint"] = "official"
    source_module_id: NonEmptyText | None = None
    formative_version: int = Field(default=1, ge=1)
    description: str | None = None
    student_instructions: str | None = None
    time_limit_minutes: int | None = Field(default=None, ge=1)
    passing_score_percentage: int = Field(default=70, ge=0, le=100)
    opening_at: AwareDatetime | None = None
    closing_at: AwareDatetime | None = None
    grade_level: str | None = None
    section: str | None = None
    status: Literal["scheduled", "open", "closed", "answered"]
    attempts_used: int = Field(default=0, ge=0)
    attempts_remaining: int = Field(default=0, ge=0)
    unlimited_attempts: bool = False
    has_in_progress_attempt: bool = False
    results_released: bool = False


class StudentQuizAnswer(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    question_id: int = Field(ge=0)
    answer: str | bool


class StudentQuizSubmissionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    answers: list[StudentQuizAnswer] = Field(min_length=1)
    attempt_id: NonEmptyText | None = None


class StudentQuizAttemptSaveRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    answers: list[StudentQuizAnswer]


class StudentQuizAttemptSaveResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    attempt_id: NonEmptyText
    saved_at: AwareDatetime


class StudentQuizSubmissionResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    id: NonEmptyText
    status: Literal["answered"]
    attempt_id: NonEmptyText | None = None
    attempt_number: int = Field(default=1, ge=1)


class LessonPracticeStartResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    quiz_id: NonEmptyText
    version: int = Field(ge=1)
