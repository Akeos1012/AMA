"""Class relationship models; services convert Firestore timestamps to datetimes."""

from typing import Annotated, Literal

from pydantic import (
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    field_validator,
)

from app.services.school_year import current_school_year


NonEmptyText = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, strict=True),
]
SectionName = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=30, strict=True),
]
SchoolYear = Annotated[
    str,
    StringConstraints(pattern=r"^\d{4}-\d{4}$", strict=True),
]
GradeLevel = Literal[
    "Grade 1",
    "Grade 2",
    "Grade 3",
    "Grade 4",
    "Grade 5",
    "Grade 6",
]
ClassStatus = Literal["active", "inactive"]
AssignmentStatus = Literal["active", "inactive"]
MembershipStatus = Literal["active", "inactive"]
ScheduleDay = Literal["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"]
ScheduleTime = Annotated[
    str,
    StringConstraints(pattern=r"^(?:[01]\d|2[0-3]):[0-5]\d$"),
]


class ClassScheduleEntry(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    id: NonEmptyText
    day: ScheduleDay
    start_time: ScheduleTime
    end_time: ScheduleTime
    subject_id: NonEmptyText
    teacher_uid: NonEmptyText


class ClassCreateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    name: NonEmptyText
    grade_level: GradeLevel
    section: SectionName
    school_year: SchoolYear = Field(default_factory=current_school_year)
    capacity: int | None = Field(default=None, ge=1, le=100)
    status: ClassStatus = "active"
    lead_teacher_uid: NonEmptyText | None = None
    schedule: list[ClassScheduleEntry] = Field(default_factory=list)

    @field_validator("grade_level", mode="before")
    @classmethod
    def strip_grade_level(cls, value):
        return value.strip() if isinstance(value, str) else value


class ClassUpdateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    name: NonEmptyText | None = None
    grade_level: GradeLevel | None = None
    section: SectionName | None = None
    school_year: SchoolYear | None = None
    capacity: int | None = Field(default=None, ge=1, le=100)
    status: ClassStatus | None = None
    lead_teacher_uid: NonEmptyText | None = None
    schedule: list[ClassScheduleEntry] | None = None

    @field_validator("grade_level", mode="before")
    @classmethod
    def strip_grade_level(cls, value):
        return value.strip() if isinstance(value, str) else value

    def model_post_init(self, __context: object) -> None:
        if not self.model_fields_set:
            raise ValueError("At least one class field must be provided.")

        for field_name in self.model_fields_set:
            if field_name not in {"lead_teacher_uid", "capacity"} and getattr(
                self, field_name
            ) is None:
                raise ValueError(f"{field_name} cannot be null.")


class ClassResponse(BaseModel):
    """Persisted class data with timezone-aware datetimes."""

    model_config = ConfigDict(extra="forbid", strict=True)

    id: NonEmptyText
    name: NonEmptyText
    grade_level: GradeLevel
    section: SectionName
    school_year: SchoolYear = Field(default_factory=current_school_year)
    capacity: int | None = Field(default=None, ge=1, le=100)
    status: ClassStatus
    lead_teacher_uid: NonEmptyText | None = None
    schedule: list[ClassScheduleEntry] = Field(default_factory=list)
    created_at: AwareDatetime
    updated_at: AwareDatetime


class TeacherSubjectAssignmentCreateRequest(BaseModel):
    """Assignment input; teacher_uid must be independently authorized by the API."""

    model_config = ConfigDict(extra="forbid", strict=True)

    class_id: NonEmptyText
    subject_id: NonEmptyText
    teacher_uid: NonEmptyText
    status: AssignmentStatus = "active"


class TeacherSubjectAssignmentResponse(BaseModel):
    """Persisted assignment data with timezone-aware datetimes."""

    model_config = ConfigDict(extra="forbid", strict=True)

    id: NonEmptyText
    class_id: NonEmptyText
    subject_id: NonEmptyText
    teacher_uid: NonEmptyText
    status: AssignmentStatus
    created_at: AwareDatetime
    updated_at: AwareDatetime


class StudentMembershipCreateRequest(BaseModel):
    """Membership input; student_uid must be verified by the API, not trusted."""

    model_config = ConfigDict(extra="forbid", strict=True)

    class_id: NonEmptyText
    student_uid: NonEmptyText
    status: MembershipStatus = "active"


class StudentMembershipResponse(BaseModel):
    """Persisted membership data with timezone-aware datetimes."""

    model_config = ConfigDict(extra="forbid", strict=True)

    id: NonEmptyText
    class_id: NonEmptyText
    student_uid: NonEmptyText
    status: MembershipStatus
    created_at: AwareDatetime
    updated_at: AwareDatetime
