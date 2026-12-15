from datetime import datetime
from typing import Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field

from app.models.lesson import NonEmptyText

ActivityStatus = Literal["draft", "published"]


class ActivityCreateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: NonEmptyText = Field(max_length=200)
    instructions: str | None = Field(default=None, max_length=20000)
    subject_id: NonEmptyText
    class_id: NonEmptyText
    class_ids: list[NonEmptyText] | None = None
    module_id: NonEmptyText | None = None
    due_at: AwareDatetime | None = None
    points: int = Field(default=100, ge=1, le=1000)
    allow_late_submissions: bool = False


class ActivityUpdateRequest(BaseModel):
    """The subject is fixed once an activity exists."""

    model_config = ConfigDict(extra="forbid")

    title: NonEmptyText | None = Field(default=None, max_length=200)
    instructions: str | None = Field(default=None, max_length=20000)
    class_ids: list[NonEmptyText] | None = Field(default=None, min_length=1)
    module_id: NonEmptyText | None = None
    due_at: AwareDatetime | None = None
    points: int | None = Field(default=None, ge=1, le=1000)
    allow_late_submissions: bool | None = None


class ActivityFileResponse(BaseModel):
    id: str
    original_name: str
    content_type: str
    size_bytes: int
    created_at: datetime


class ActivityResponse(BaseModel):
    id: str
    teacher_id: str
    subject_id: str
    class_id: str
    class_ids: list[str]
    module_id: str | None
    title: str
    instructions: str | None
    due_at: datetime | None
    points: int
    allow_late_submissions: bool
    status: ActivityStatus
    published_at: datetime | None
    created_at: datetime
    updated_at: datetime
    attachments: list[ActivityFileResponse] = Field(default_factory=list)
    submitted_count: int = 0
    graded_count: int = 0


class SubmissionResponse(BaseModel):
    id: str
    text_response: str | None
    submitted_at: datetime
    late: bool
    files: list[ActivityFileResponse]
    score: float | None
    feedback: str | None
    graded_at: datetime | None


StudentActivityState = Literal["open", "submitted", "late", "graded", "missing", "closed"]


class StudentActivityResponse(BaseModel):
    id: str
    title: str
    instructions: str | None
    subject_id: str
    module_id: str | None
    due_at: datetime | None
    points: int
    allow_late_submissions: bool
    attachments: list[ActivityFileResponse]
    state: StudentActivityState
    can_submit: bool
    submission: SubmissionResponse | None


class SubmissionRosterRow(BaseModel):
    student_uid: str
    name: str
    class_id: str
    section: str | None
    state: Literal["missing", "submitted", "late", "graded"]
    submission: SubmissionResponse | None


class SubmissionRosterResponse(BaseModel):
    activity: ActivityResponse
    students: list[SubmissionRosterRow]


class GradeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    score: float = Field(ge=0)
    feedback: str | None = Field(default=None, max_length=5000)
