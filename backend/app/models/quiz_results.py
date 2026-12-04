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


class QuizStudentResultSummary(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    student_uid: str
    name: str
    submitted: bool
    submitted_at: datetime | None = None
    score: QuizResultScore | None = None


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


class EssayQuestionGrade(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    question_id: int = Field(ge=0)
    rubric_scores: list[bool] = Field(min_length=1)


class QuizEssayGradeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    essay_grades: list[EssayQuestionGrade]
