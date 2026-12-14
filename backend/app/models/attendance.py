from datetime import date
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from app.models.lesson import NonEmptyText

AttendanceStatus = Literal["present", "absent", "late", "excused"]


class AttendanceEntry(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    student_uid: NonEmptyText
    status: AttendanceStatus
    remarks: str | None = Field(default=None, max_length=300)


class AttendanceSaveRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    class_id: NonEmptyText
    subject_id: NonEmptyText
    attendance_date: date
    records: list[AttendanceEntry] = Field(min_length=1, max_length=200)


class AttendanceRosterRow(BaseModel):
    student_uid: str
    name: str
    status: AttendanceStatus | None = None
    remarks: str | None = None


class AttendanceDayResponse(BaseModel):
    class_id: str
    subject_id: str
    attendance_date: date
    recorded: bool
    students: list[AttendanceRosterRow]


class AttendanceSummaryRow(BaseModel):
    student_uid: str
    name: str
    present: int = 0
    absent: int = 0
    late: int = 0
    excused: int = 0
    days_recorded: int = 0
    attendance_rate: float = 0.0


class AttendanceSummaryResponse(BaseModel):
    class_id: str
    subject_id: str
    date_from: date
    date_to: date
    session_dates: list[date]
    students: list[AttendanceSummaryRow]
