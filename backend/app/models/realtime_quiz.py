from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from typing import Annotated


RoomCode = Annotated[str, StringConstraints(min_length=6, max_length=6, pattern="^[A-Z0-9]{6}$")]


class RealtimeJoinRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    room_code: RoomCode


class RealtimeAnswerRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    answer: str | bool


class RealtimeParticipant(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    student_uid: str | None
    name: str
    score: int = Field(ge=0)
    correct_count: int = Field(ge=0)
    joined_at: datetime
    incorrect_count: int = Field(default=0, ge=0)
    unanswered_count: int = Field(default=0, ge=0)
    question_count: int = Field(default=0, ge=0)
    response_time_ms: int = Field(default=0, ge=0)
    average_response_time_ms: int = Field(default=0, ge=0)
    rank: int = Field(default=0, ge=0)
    question_results: list[dict[str, Any]] = Field(default_factory=list)


class RealtimeSessionResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    session_id: str
    quiz_id: str
    title: str
    room_code: str | None = None
    status: Literal["waiting", "active", "paused", "completed", "closed"]
    participant_count: int = Field(ge=0)
    participants: list[RealtimeParticipant] = Field(default_factory=list)
    current_question_index: int = Field(ge=-1)
    question_count: int = Field(ge=0)
    question_started_at: datetime | None = None
    question_deadline: datetime | None = None
    current_question: dict[str, Any] | None = None
    submissions_received: int = Field(default=0, ge=0)
    correct_responses: int = Field(default=0, ge=0)
    incorrect_responses: int = Field(default=0, ge=0)
    leaderboard: list[RealtimeParticipant] = Field(default_factory=list)
    show_correct_answers: bool = False
    display_leaderboard: bool = False
    correct_answer: str | bool | None = None
    answer_revealed: bool = False
    student_has_submitted: bool = False
    student_submitted_answer: str | bool | None = None


class RealtimeAnswerResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    accepted: bool


class RealtimeSessionResultsResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    session_id: str
    quiz_id: str
    title: str
    completed_at: datetime | None = None
    participants: list[RealtimeParticipant]
    leaderboard: list[RealtimeParticipant] = Field(default_factory=list)
    leaderboard_visible: bool = False
    show_correct_answers: bool = False
    class_average_score: float = 0
    class_accuracy: float = 0
    average_response_time_ms: int = 0
    question_summaries: list[dict[str, Any]] = Field(default_factory=list)


class RealtimeSessionHistoryItem(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    session_id: str
    quiz_id: str
    title: str
    status: Literal["completed", "closed"]
    completed_at: datetime | None = None
    participant_count: int = Field(ge=0)
