from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class QuizResultScore(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    earned_points: float = Field(ge=0)
    possible_points: float = Field(gt=0)
    percentage: float = Field(ge=0, le=100)
    is_final: bool
    pending_essay_count: int = Field(ge=0)
    passed: bool | None = None


class QuizAttemptOption(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    attempt_id: str
    attempt_number: int = Field(default=1, ge=1)
    submitted_at: datetime | None = None


class QuizStudentResultSummary(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    student_uid: str
    name: str
    submitted: bool
    submitted_at: datetime | None = None
    score: QuizResultScore | None = None
    attempt_count: int = Field(default=0, ge=0)
    best_attempt_id: str | None = None
    best_attempt_number: int | None = Field(default=None, ge=1)
    attempts: list[QuizAttemptOption] = Field(default_factory=list)
    # Section the student belongs to, for quizzes published to many sections.
    class_id: str | None = None
    section: str | None = None


class QuizResultSection(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    class_id: str
    grade_level: str | None = None
    section: str | None = None


class QuizResultsResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    quiz_id: str
    title: str
    target_grade: str
    target_section: str
    total_students_assigned: int = Field(ge=0)
    students_submitted: int = Field(ge=0)
    completion_percentage: float = Field(ge=0, le=100)
    students: list[QuizStudentResultSummary]
    sections: list[QuizResultSection] = Field(default_factory=list)


class QuizRubricCriterionResult(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    criterion: str
    met: bool | None


class QuizResultQuestion(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    question_id: int = Field(ge=0)
    question_type: Literal[
        "multiple_choice",
        "true_false",
        "identification",
        "essay",
    ]
    prompt: str
    student_answer: str | bool | None = None
    correct_answer: str | bool | None = None
    correctness: Literal[
        "correct",
        "incorrect",
        "partially_correct",
        "pending",
        "not_submitted",
    ]
    earned_points: float = Field(ge=0)
    possible_points: float = Field(gt=0)
    rubric: list[QuizRubricCriterionResult] = Field(default_factory=list)


class QuizStudentResultDetail(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    quiz_id: str
    title: str
    student: QuizStudentResultSummary
    questions: list[QuizResultQuestion]
    attempt_id: str | None = None
    attempt_number: int = Field(default=1, ge=1)


class StudentQuizAttemptQuestionResult(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    question_id: int = Field(ge=0)
    question_type: Literal[
        "multiple_choice",
        "true_false",
        "identification",
        "essay",
    ]
    prompt: str
    student_answer: str | bool | None = None
    correctness: Literal[
        "correct",
        "incorrect",
        "partially_correct",
        "pending",
        "not_submitted",
    ]
    earned_points: float = Field(ge=0)
    possible_points: float = Field(gt=0)
    feedback: list[QuizRubricCriterionResult] = Field(default_factory=list)
    correct_answer: str | bool | None = None
    explanation: str | None = None


class StudentQuizAttemptResult(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    attempt_id: str
    attempt_number: int = Field(ge=1)
    submitted_at: datetime | None = None
    score: QuizResultScore
    questions: list[StudentQuizAttemptQuestionResult]


class StudentQuizResultsResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    quiz_id: str
    title: str
    attempts: list[StudentQuizAttemptResult]
    best_attempt_id: str | None = None
    answer_key_released: bool = False


class EssayQuestionGrade(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    question_id: int = Field(ge=0)
    rubric_scores: list[bool] = Field(min_length=1)


class QuizEssayGradeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    essay_grades: list[EssayQuestionGrade]
    attempt_id: str | None = None
