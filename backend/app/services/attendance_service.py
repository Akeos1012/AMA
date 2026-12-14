import uuid
from datetime import date, datetime, timedelta, timezone

from fastapi import HTTPException
from sqlmodel import Session, select

from app.db.models import AttendanceRecord, ClassMembership, User
from app.models.attendance import (
    AttendanceDayResponse,
    AttendanceRosterRow,
    AttendanceSaveRequest,
    AttendanceSummaryResponse,
    AttendanceSummaryRow,
)
from app.services.lesson_access_service import teacher_can_manage_lesson
from app.validation.lesson_validation import validate_document_id

MAX_SUMMARY_DAYS = 366
# School days follow Philippine time (UTC+8, no daylight saving).
MANILA = timezone(timedelta(hours=8))


def manila_today() -> date:
    return datetime.now(MANILA).date()


def _require_teacher_pair(
    session: Session, teacher_uid: str, class_id: str, subject_id: str
) -> None:
    validate_document_id(class_id, "class ID")
    validate_document_id(subject_id, "subject ID")
    if not teacher_can_manage_lesson(session, teacher_uid, class_id, subject_id):
        raise HTTPException(
            status_code=403,
            detail="You do not teach this subject in this class.",
        )


def _roster(session: Session, class_id: str) -> list[tuple[str, str]]:
    """Active students of a class as (uid, name), sorted by name."""
    uids = {
        membership.student_uid
        for membership in session.exec(
            select(ClassMembership)
            .where(ClassMembership.class_id == class_id)
            .where(ClassMembership.status == "active")
        ).all()
    }
    if not uids:
        return []
    profiles = {
        user.uid: user for user in session.exec(select(User).where(User.uid.in_(uids))).all()
    }
    roster = []
    for uid in uids:
        profile = profiles.get(uid)
        name = (profile.name or profile.display_name) if profile else None
        roster.append((uid, name or uid))
    return sorted(roster, key=lambda item: (item[1].casefold(), item[0]))


def get_attendance_day(
    session: Session,
    teacher_uid: str,
    class_id: str,
    subject_id: str,
    attendance_date: date,
) -> AttendanceDayResponse:
    _require_teacher_pair(session, teacher_uid, class_id, subject_id)
    records = {
        record.student_uid: record
        for record in session.exec(
            select(AttendanceRecord)
            .where(AttendanceRecord.class_id == class_id)
            .where(AttendanceRecord.subject_id == subject_id)
            .where(AttendanceRecord.attendance_date == attendance_date)
        ).all()
    }
    students = [
        AttendanceRosterRow(
            student_uid=uid,
            name=name,
            status=records[uid].status if uid in records else None,
            remarks=records[uid].remarks if uid in records else None,
        )
        for uid, name in _roster(session, class_id)
    ]
    return AttendanceDayResponse(
        class_id=class_id,
        subject_id=subject_id,
        attendance_date=attendance_date,
        recorded=bool(records),
        students=students,
    )


def save_attendance_day(
    session: Session,
    teacher_uid: str,
    request: AttendanceSaveRequest,
) -> AttendanceDayResponse:
    _require_teacher_pair(session, teacher_uid, request.class_id, request.subject_id)
    if request.attendance_date > manila_today():
        raise HTTPException(status_code=422, detail="Attendance cannot be recorded for a future date.")

    active = {uid for uid, _ in _roster(session, request.class_id)}
    seen: set[str] = set()
    for entry in request.records:
        if entry.student_uid in seen:
            raise HTTPException(status_code=422, detail="Each student can appear only once.")
        seen.add(entry.student_uid)
        if entry.student_uid not in active:
            raise HTTPException(
                status_code=422,
                detail="Attendance can only be recorded for active students of this class.",
            )

    existing = {
        record.student_uid: record
        for record in session.exec(
            select(AttendanceRecord)
            .where(AttendanceRecord.class_id == request.class_id)
            .where(AttendanceRecord.subject_id == request.subject_id)
            .where(AttendanceRecord.attendance_date == request.attendance_date)
            .where(AttendanceRecord.student_uid.in_(seen))
        ).all()
    }
    now = datetime.now(timezone.utc)
    for entry in request.records:
        remarks = (entry.remarks or "").strip() or None
        record = existing.get(entry.student_uid)
        if record is None:
            session.add(
                AttendanceRecord(
                    id=str(uuid.uuid4()),
                    class_id=request.class_id,
                    subject_id=request.subject_id,
                    attendance_date=request.attendance_date,
                    student_uid=entry.student_uid,
                    status=entry.status,
                    remarks=remarks,
                    recorded_by=teacher_uid,
                    created_at=now,
                    updated_at=now,
                )
            )
        else:
            record.status = entry.status
            record.remarks = remarks
            record.recorded_by = teacher_uid
            record.updated_at = now
            session.add(record)
    session.commit()
    return get_attendance_day(
        session, teacher_uid, request.class_id, request.subject_id, request.attendance_date
    )


def get_attendance_summary(
    session: Session,
    teacher_uid: str,
    class_id: str,
    subject_id: str,
    date_from: date,
    date_to: date,
) -> AttendanceSummaryResponse:
    _require_teacher_pair(session, teacher_uid, class_id, subject_id)
    if date_from > date_to:
        raise HTTPException(status_code=422, detail="The start date must be on or before the end date.")
    if (date_to - date_from).days >= MAX_SUMMARY_DAYS:
        raise HTTPException(status_code=422, detail="Choose a range of one year or less.")

    records = session.exec(
        select(AttendanceRecord)
        .where(AttendanceRecord.class_id == class_id)
        .where(AttendanceRecord.subject_id == subject_id)
        .where(AttendanceRecord.attendance_date >= date_from)
        .where(AttendanceRecord.attendance_date <= date_to)
    ).all()
    rows = {uid: AttendanceSummaryRow(student_uid=uid, name=name) for uid, name in _roster(session, class_id)}
    for record in records:
        row = rows.get(record.student_uid)
        if row is None:
            continue  # student no longer active in this class
        setattr(row, record.status, getattr(row, record.status) + 1)
        row.days_recorded += 1
    for row in rows.values():
        attended = row.present + row.late
        row.attendance_rate = (
            round(attended / row.days_recorded * 100, 1) if row.days_recorded else 0.0
        )
    return AttendanceSummaryResponse(
        class_id=class_id,
        subject_id=subject_id,
        date_from=date_from,
        date_to=date_to,
        session_dates=sorted({record.attendance_date for record in records}),
        students=list(rows.values()),
    )
