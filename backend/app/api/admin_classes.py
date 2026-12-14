import uuid
from datetime import datetime, timezone
from typing import Any, Callable

from fastapi import APIRouter, Depends, HTTPException, status
from firebase_admin import auth as firebase_auth
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, select

import importlib

from app.api.auth import require_admin, verify_firebase_token
from app.db.models import (
    Class,
    ClassAdviserConstraint,
    ClassMembership,
    ClassTeacherAssignment,
    Subject,
    User,
)
from app.db.session import get_session

_class_models = importlib.import_module("app.models.class")
ClassCreateRequest = _class_models.ClassCreateRequest
ClassResponse = _class_models.ClassResponse
ClassUpdateRequest = _class_models.ClassUpdateRequest
ClassScheduleEntry = _class_models.ClassScheduleEntry
StudentMembershipCreateRequest = _class_models.StudentMembershipCreateRequest
StudentMembershipResponse = _class_models.StudentMembershipResponse
TeacherSubjectAssignmentCreateRequest = (
    _class_models.TeacherSubjectAssignmentCreateRequest
)
TeacherSubjectAssignmentResponse = _class_models.TeacherSubjectAssignmentResponse

router = APIRouter(dependencies=[Depends(require_admin)])
teacher_router = APIRouter()


def validate_document_id(value: str, label: str) -> str:
    if not value or len(value.encode("utf-8")) > 1500 or "/" in value or value in {".", ".."}:
        raise HTTPException(status_code=422, detail=f"Invalid {label}.")
    return value


def class_response(record: Class) -> ClassResponse:
    try:
        return ClassResponse.model_validate(
            {
                "id": record.id,
                "name": record.name,
                "grade_level": record.grade_level,
                "section": record.section,
                "school_year": record.school_year,
                "capacity": record.capacity,
                "status": record.status,
                "lead_teacher_uid": record.lead_teacher_uid,
                "schedule": record.schedule,
                "created_at": record.created_at,
                "updated_at": record.updated_at or record.created_at,
            }
        )
    except (TypeError, ValueError):
        raise HTTPException(
            status_code=500,
            detail="Stored class data is invalid.",
        ) from None


def assignment_response(record: ClassTeacherAssignment) -> TeacherSubjectAssignmentResponse:
    return TeacherSubjectAssignmentResponse.model_validate(
        {
            "id": record.id,
            "class_id": record.class_id,
            "subject_id": record.subject_id,
            "teacher_uid": record.teacher_uid,
            "status": record.status,
            "created_at": record.created_at,
            "updated_at": record.updated_at or record.created_at,
        }
    )


def membership_response(record: ClassMembership) -> StudentMembershipResponse:
    return StudentMembershipResponse.model_validate(
        {
            "id": record.id,
            "class_id": record.class_id,
            "student_uid": record.student_uid,
            "status": record.status,
            "created_at": record.created_at,
            "updated_at": record.updated_at or record.created_at,
        }
    )


def validate_account(session: Session, uid: str, expected_role: str) -> User:
    validate_document_id(uid, "account ID")
    profile = session.get(User, uid)
    if profile is None:
        raise HTTPException(
            status_code=422,
            detail=(
                f"This {expected_role}'s profile is incomplete."
                if expected_role == "teacher"
                else "The user profile is incomplete."
            ),
        )
    try:
        account = firebase_auth.get_user(uid)
    except firebase_auth.UserNotFoundError:
        raise HTTPException(status_code=404, detail="User account not found.") from None

    claims = account.custom_claims or {}
    if (
        account.disabled
        or profile.status != "active"
        or profile.role != expected_role
        or claims.get("role") != expected_role
    ):
        raise HTTPException(
            status_code=422,
            detail=f"An active {expected_role} account is required.",
        )
    return profile


def validate_student_membership_eligibility(
    session: Session, uid: str, grade_level: str
) -> User:
    validate_document_id(uid, "account ID")
    try:
        account = firebase_auth.get_user(uid)
    except firebase_auth.UserNotFoundError:
        raise HTTPException(status_code=404, detail="User account not found.") from None

    profile = session.get(User, uid)
    if profile is None:
        raise HTTPException(status_code=404, detail="User account not found.")
    claims = account.custom_claims or {}
    if (
        account.disabled
        or claims.get("role") != "student"
        or profile.role != "student"
        or profile.status != "active"
        or profile.grade_level != grade_level
    ):
        raise HTTPException(
            status_code=403,
            detail="An active student account registered for this grade is required.",
        )
    return profile


def require_active_class(session: Session, class_id: str) -> Class:
    validate_document_id(class_id, "class ID")
    record = session.get(Class, class_id)
    if record is None:
        raise HTTPException(status_code=404, detail="Class not found.")
    if record.status != "active":
        raise HTTPException(
            status_code=409,
            detail="The class is inactive and cannot accept new assignments or members.",
        )
    return record


def require_active_class_data(record: Class) -> None:
    if record.status != "active":
        raise HTTPException(
            status_code=409,
            detail="The class is inactive and cannot accept new assignments or members.",
        )


def validate_teacher_subject(subject: Subject, teacher_uid: str) -> None:
    if subject.status != "active":
        raise HTTPException(status_code=422, detail="An active subject is required.")
    if teacher_uid not in (subject.teacher_ids or []):
        raise HTTPException(
            status_code=422,
            detail="The teacher is not assigned to this subject.",
        )


def validate_subject_class(subject: Subject, grade_level: str) -> None:
    if grade_level not in (subject.grade_levels or []):
        raise HTTPException(
            status_code=422,
            detail="The subject is not available for this class's grade level.",
        )


def active_membership_count(session: Session, class_id: str) -> int:
    statement = (
        select(func.count(func.distinct(ClassMembership.student_uid)))
        .where(ClassMembership.class_id == class_id)
        .where(ClassMembership.status == "active")
    )
    return session.exec(statement).one()


def validate_teacher_availability(
    session: Session,
    class_id: str | None,
    school_year: str,
    schedule: list[dict[str, Any]],
) -> None:
    """A teacher cannot be scheduled in two active classes of the same school
    year at overlapping times (#21)."""
    teacher_uids = {entry["teacher_uid"] for entry in schedule}
    if not teacher_uids:
        return
    others = session.exec(
        select(Class)
        .where(Class.school_year == school_year)
        .where(Class.status == "active")
    ).all()
    for other in others:
        if other.id == class_id:
            continue
        for existing in other.schedule or []:
            if not isinstance(existing, dict) or existing.get("teacher_uid") not in teacher_uids:
                continue
            for entry in schedule:
                if (
                    entry["teacher_uid"] == existing.get("teacher_uid")
                    and entry["day"] == existing.get("day")
                    and entry["start_time"] < existing.get("end_time", "")
                    and entry["end_time"] > existing.get("start_time", "")
                ):
                    teacher = session.get(User, entry["teacher_uid"])
                    teacher_name = (
                        (teacher.name or teacher.display_name) if teacher else None
                    ) or "This teacher"
                    raise HTTPException(
                        status_code=409,
                        detail=(
                            f"{teacher_name} is already scheduled in "
                            f"{other.grade_level} - {other.section} on "
                            f"{existing.get('day')} {existing.get('start_time')}"
                            f"-{existing.get('end_time')}."
                        ),
                    )


def validate_class_schedule(
    session: Session,
    status_value: str,
    grade_level: str,
    schedule: list[dict[str, Any]],
    *,
    class_id: str | None = None,
    school_year: str | None = None,
) -> None:
    if schedule and status_value != "active":
        raise HTTPException(
            status_code=409,
            detail="Schedules can only be assigned to an active class.",
        )

    entry_ids: set[str] = set()
    entries_by_day: dict[str, list[dict[str, Any]]] = {}
    for entry in schedule:
        entry_id = entry["id"]
        if entry_id in entry_ids:
            raise HTTPException(
                status_code=422,
                detail="Schedule entry IDs must be unique within a class.",
            )
        entry_ids.add(entry_id)
        if entry["start_time"] >= entry["end_time"]:
            raise HTTPException(
                status_code=422,
                detail="Schedule end time must be later than start time.",
            )

        day_entries = entries_by_day.setdefault(entry["day"], [])
        if any(
            entry["start_time"] < current["end_time"]
            and entry["end_time"] > current["start_time"]
            for current in day_entries
        ):
            raise HTTPException(
                status_code=422,
                detail="Schedule entries cannot overlap on the same day.",
            )
        day_entries.append(entry)

        subject = session.get(Subject, entry["subject_id"])
        if subject is None:
            raise HTTPException(status_code=404, detail="Subject not found.")
        validate_account(session, entry["teacher_uid"], "teacher")
        validate_teacher_subject(subject, entry["teacher_uid"])
        validate_subject_class(subject, grade_level)

    if school_year is not None and status_value == "active":
        validate_teacher_availability(session, class_id, school_year, schedule)


# ---------------------------------------------------------------------------
# Teacher-facing "My Classes"
# ---------------------------------------------------------------------------
@teacher_router.get("/teacher/classes")
def list_teacher_classes(
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    include_students: bool = True,
    session: Session = Depends(get_session),
) -> list[dict[str, Any]]:
    teacher_uid = decoded_token.get("uid")
    if decoded_token.get("role") != "teacher":
        raise HTTPException(status_code=403, detail="Insufficient permissions.")
    if not isinstance(teacher_uid, str) or not teacher_uid:
        raise HTTPException(status_code=401, detail="Invalid Firebase ID token.")

    validate_document_id(teacher_uid, "teacher ID")
    validate_account(session, teacher_uid, "teacher")

    advised_class_ids = set(
        session.exec(
            select(Class.id)
            .where(Class.lead_teacher_uid == teacher_uid)
            .where(Class.status == "active")
        ).all()
    )
    assigned_class_ids = set(
        session.exec(
            select(ClassTeacherAssignment.class_id)
            .where(ClassTeacherAssignment.teacher_uid == teacher_uid)
            .where(ClassTeacherAssignment.status == "active")
        ).all()
    )
    class_ids = sorted(advised_class_ids | assigned_class_ids)
    if not class_ids:
        return []

    active_classes = session.exec(
        select(Class).where(Class.id.in_(class_ids)).where(Class.status == "active")
    ).all()
    class_by_id = {record.id: record for record in active_classes}
    active_class_ids = list(class_by_id.keys())

    assignments_by_class: dict[str, list[ClassTeacherAssignment]] = {}
    all_subject_ids: set[str] = set()
    if active_class_ids:
        all_assignments = session.exec(
            select(ClassTeacherAssignment).where(
                ClassTeacherAssignment.class_id.in_(active_class_ids)
            )
        ).all()
        for assignment in all_assignments:
            assignments_by_class.setdefault(assignment.class_id, []).append(assignment)
            if assignment.status == "active" and assignment.teacher_uid == teacher_uid:
                all_subject_ids.add(assignment.subject_id)

    subject_by_id: dict[str, Subject] = {}
    if all_subject_ids:
        subjects = session.exec(
            select(Subject).where(Subject.id.in_(all_subject_ids))
        ).all()
        subject_by_id = {subject.id: subject for subject in subjects}

    memberships_by_class: dict[str, list[ClassMembership]] = {}
    all_student_uids: set[str] = set()
    if active_class_ids:
        all_memberships = session.exec(
            select(ClassMembership).where(
                ClassMembership.class_id.in_(active_class_ids)
            )
        ).all()
        for membership in all_memberships:
            memberships_by_class.setdefault(membership.class_id, []).append(membership)
            if membership.status == "active":
                all_student_uids.add(membership.student_uid)

    profile_by_uid: dict[str, User] = {}
    if include_students and all_student_uids:
        profiles = session.exec(
            select(User).where(User.uid.in_(all_student_uids))
        ).all()
        profile_by_uid = {profile.uid: profile for profile in profiles}

    teacher_classes: list[dict[str, Any]] = []
    for class_id in active_class_ids:
        class_data = class_by_id[class_id]

        subject_entries: list[dict[str, Any]] = []
        seen_subject_ids: set[str] = set()
        for assignment in assignments_by_class.get(class_id, []):
            if assignment.status != "active" or assignment.teacher_uid != teacher_uid:
                continue
            subject_id = assignment.subject_id
            if subject_id in seen_subject_ids:
                continue
            seen_subject_ids.add(subject_id)

            subject = subject_by_id.get(subject_id)
            if subject is None:
                continue
            if (
                subject.status != "active"
                or teacher_uid not in (subject.teacher_ids or [])
                or class_data.grade_level not in (subject.grade_levels or [])
            ):
                continue
            subject_entries.append(
                {
                    "id": subject_id,
                    "name": subject.name,
                    "code": subject.code,
                    "teacher_uids": list(subject.teacher_ids or []),
                }
            )

        if not subject_entries and class_data.lead_teacher_uid != teacher_uid:
            continue

        students: list[dict[str, Any]] = []
        seen_student_uids: set[str] = set()
        active_student_uids: set[str] = set()
        for membership in memberships_by_class.get(class_id, []):
            if membership.status != "active":
                continue
            student_uid = membership.student_uid
            if student_uid in seen_student_uids:
                continue
            seen_student_uids.add(student_uid)
            active_student_uids.add(student_uid)
            if not include_students:
                continue
            profile = profile_by_uid.get(student_uid)
            students.append(
                {
                    "uid": student_uid,
                    "name": (profile.name if profile else None)
                    or (profile.display_name if profile else None)
                    or student_uid,
                    "grade_level": profile.grade_level if profile else None,
                    "section": profile.section if profile else None,
                }
            )

        teacher_classes.append(
            {
                "id": class_id,
                "name": class_data.name,
                "grade_level": class_data.grade_level,
                "section": class_data.section,
                "status": class_data.status,
                "lead_teacher_uid": class_data.lead_teacher_uid,
                "is_adviser": class_data.lead_teacher_uid == teacher_uid,
                "school_year": class_data.school_year,
                "student_count": len(active_student_uids),
                "students": students,
                "assigned_subjects": subject_entries,
                # Only this teacher's own time slots (for Faculty Load).
                "schedule": [
                    entry
                    for entry in (class_data.schedule or [])
                    if isinstance(entry, dict) and entry.get("teacher_uid") == teacher_uid
                ],
            }
        )

    return sorted(
        teacher_classes,
        key=lambda item: (
            str(item.get("grade_level", "")).casefold(),
            str(item.get("section", "")).casefold(),
            str(item.get("id", "")).casefold(),
        ),
    )


# ---------------------------------------------------------------------------
# Admin: classes
# ---------------------------------------------------------------------------
@router.get("/admin/classes", response_model=list[ClassResponse])
def list_classes(session: Session = Depends(get_session)) -> list[ClassResponse]:
    records = session.exec(select(Class)).all()
    return sorted(
        (class_response(record) for record in records),
        key=lambda item: (item.grade_level.casefold(), item.section.casefold(), item.id),
    )


@router.post(
    "/admin/classes",
    response_model=ClassResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_class(
    data: ClassCreateRequest, session: Session = Depends(get_session)
) -> ClassResponse:
    if data.lead_teacher_uid is not None:
        validate_account(session, data.lead_teacher_uid, "teacher")

    schedule = [entry.model_dump() for entry in data.schedule]
    validate_class_schedule(
        session,
        data.status,
        data.grade_level,
        schedule,
        school_year=data.school_year,
    )

    now = datetime.now(timezone.utc)
    record = Class(
        id=str(uuid.uuid4()),
        name=data.name,
        grade_level=data.grade_level,
        section=data.section,
        school_year=data.school_year,
        capacity=data.capacity,
        status=data.status,
        lead_teacher_uid=data.lead_teacher_uid,
        schedule=schedule,
        created_at=now,
        updated_at=now,
    )
    session.add(record)
    try:
        session.flush()
        if record.status == "active" and record.lead_teacher_uid:
            session.add(
                ClassAdviserConstraint(
                    class_id=record.id,
                    lead_teacher_uid=record.lead_teacher_uid,
                    school_year=record.school_year,
                )
            )
        session.commit()
    except IntegrityError:
        session.rollback()
        raise HTTPException(
            status_code=409,
            detail="A conflicting class or adviser assignment was saved concurrently.",
        ) from None

    session.refresh(record)
    return class_response(record)


@router.get("/admin/classes/{class_id}", response_model=ClassResponse)
def get_class(class_id: str, session: Session = Depends(get_session)) -> ClassResponse:
    validate_document_id(class_id, "class ID")
    record = session.get(Class, class_id)
    if record is None:
        raise HTTPException(status_code=404, detail="Class not found.")
    return class_response(record)


@router.patch("/admin/classes/{class_id}", response_model=ClassResponse)
def update_class(
    class_id: str, data: ClassUpdateRequest, session: Session = Depends(get_session)
) -> ClassResponse:
    validate_document_id(class_id, "class ID")
    changes = data.model_dump(exclude_unset=True)
    if "lead_teacher_uid" in changes and changes["lead_teacher_uid"] is not None:
        validate_account(session, changes["lead_teacher_uid"], "teacher")

    record = session.exec(
        select(Class).where(Class.id == class_id).with_for_update()
    ).first()
    if record is None:
        raise HTTPException(status_code=404, detail="Class not found.")

    old_lead_teacher_uid = record.lead_teacher_uid
    old_school_year = record.school_year

    if "section" in changes or "grade_level" in changes:
        changes["name"] = (
            f"{changes.get('grade_level', record.grade_level)} - "
            f"{changes.get('section', record.section)}"
        )

    # Re-check the schedule whenever it could create a teacher double-booking:
    # a new schedule, grade, school year, or reactivating the class.
    if (
        "schedule" in changes
        or "grade_level" in changes
        or "school_year" in changes
        or (changes.get("status") == "active" and record.status != "active")
    ):
        schedule = changes.get(
            "schedule",
            [entry if isinstance(entry, dict) else entry.model_dump() for entry in record.schedule],
        )
        schedule = [
            entry.model_dump() if isinstance(entry, ClassScheduleEntry) else entry
            for entry in schedule
        ]
        validate_class_schedule(
            session,
            changes.get("status", record.status),
            changes.get("grade_level", record.grade_level),
            schedule,
            class_id=record.id,
            school_year=changes.get("school_year", record.school_year),
        )
        if "schedule" in changes:
            changes["schedule"] = schedule

    if "capacity" in changes and changes["capacity"] is not None:
        enrolled_count = active_membership_count(session, class_id)
        if changes["capacity"] < enrolled_count:
            raise HTTPException(
                status_code=422,
                detail=(
                    f"Capacity cannot be lower than the {enrolled_count} "
                    "students already enrolled."
                ),
            )

    for field, value in changes.items():
        setattr(record, field, value)
    record.updated_at = datetime.now(timezone.utc)
    session.add(record)

    try:
        session.flush()

        new_lead_teacher_uid = record.lead_teacher_uid
        new_school_year = record.school_year
        adviser_changed = (
            old_lead_teacher_uid != new_lead_teacher_uid
            or old_school_year != new_school_year
            or ("status" in changes)
        )
        if adviser_changed:
            existing_marker = session.get(ClassAdviserConstraint, class_id)
            if existing_marker is not None:
                session.delete(existing_marker)
                session.flush()
            if record.status == "active" and new_lead_teacher_uid:
                session.add(
                    ClassAdviserConstraint(
                        class_id=class_id,
                        lead_teacher_uid=new_lead_teacher_uid,
                        school_year=new_school_year,
                    )
                )
                session.flush()

        session.commit()
    except IntegrityError:
        session.rollback()
        raise HTTPException(
            status_code=409,
            detail="A conflicting class or adviser assignment was saved concurrently.",
        ) from None

    session.refresh(record)
    return class_response(record)


# ---------------------------------------------------------------------------
# Admin: teacher assignments
# ---------------------------------------------------------------------------
@router.get(
    "/admin/classes/{class_id}/teacher-assignments",
    response_model=list[TeacherSubjectAssignmentResponse],
)
def list_teacher_assignments(
    class_id: str, session: Session = Depends(get_session)
) -> list[TeacherSubjectAssignmentResponse]:
    validate_document_id(class_id, "class ID")
    if session.get(Class, class_id) is None:
        raise HTTPException(status_code=404, detail="Class not found.")
    records = session.exec(
        select(ClassTeacherAssignment).where(ClassTeacherAssignment.class_id == class_id)
    ).all()
    return sorted(
        (assignment_response(record) for record in records),
        key=lambda item: (item.subject_id, item.teacher_uid, item.id),
    )


@router.get(
    "/admin/teacher-assignments",
    response_model=list[TeacherSubjectAssignmentResponse],
)
def list_all_teacher_assignments(
    session: Session = Depends(get_session),
) -> list[TeacherSubjectAssignmentResponse]:
    records = session.exec(select(ClassTeacherAssignment)).all()
    return sorted(
        (assignment_response(record) for record in records),
        key=lambda item: (item.teacher_uid, item.class_id, item.subject_id, item.id),
    )


@router.post(
    "/admin/classes/{class_id}/teacher-assignments",
    response_model=TeacherSubjectAssignmentResponse,
)
def create_teacher_assignment(
    class_id: str,
    data: TeacherSubjectAssignmentCreateRequest,
    session: Session = Depends(get_session),
) -> TeacherSubjectAssignmentResponse:
    validate_document_id(class_id, "class ID")
    if data.class_id != class_id:
        raise HTTPException(
            status_code=422,
            detail="The assignment class_id must match the requested class.",
        )
    class_record = require_active_class(session, class_id)
    validate_document_id(data.subject_id, "subject ID")
    subject = session.get(Subject, data.subject_id)
    if subject is None:
        raise HTTPException(status_code=404, detail="Subject not found.")
    validate_account(session, data.teacher_uid, "teacher")
    validate_teacher_subject(subject, data.teacher_uid)
    validate_subject_class(subject, class_record.grade_level)

    existing = session.exec(
        select(ClassTeacherAssignment)
        .where(ClassTeacherAssignment.class_id == class_id)
        .where(ClassTeacherAssignment.subject_id == data.subject_id)
        .where(ClassTeacherAssignment.teacher_uid == data.teacher_uid)
        .with_for_update()
    ).first()

    if data.status == "active":
        conflicting = session.exec(
            select(ClassTeacherAssignment)
            .where(ClassTeacherAssignment.class_id == class_id)
            .where(ClassTeacherAssignment.subject_id == data.subject_id)
            .where(ClassTeacherAssignment.status == "active")
        ).first()
        if conflicting is not None and (
            existing is None or conflicting.id != existing.id
        ):
            raise HTTPException(
                status_code=409,
                detail="This subject is already assigned to another teacher in this section.",
            )

    now = datetime.now(timezone.utc)
    if existing is not None:
        if existing.status != data.status:
            existing.status = data.status
            existing.updated_at = now
            session.add(existing)
            session.commit()
            session.refresh(existing)
        return assignment_response(existing)

    record = ClassTeacherAssignment(
        id=str(uuid.uuid4()),
        class_id=class_id,
        subject_id=data.subject_id,
        teacher_uid=data.teacher_uid,
        status=data.status,
        created_at=now,
        updated_at=now,
    )
    session.add(record)
    try:
        session.commit()
    except IntegrityError:
        session.rollback()
        existing = session.exec(
            select(ClassTeacherAssignment)
            .where(ClassTeacherAssignment.class_id == class_id)
            .where(ClassTeacherAssignment.subject_id == data.subject_id)
            .where(ClassTeacherAssignment.teacher_uid == data.teacher_uid)
        ).first()
        if existing is not None and existing.status == "active":
            return assignment_response(existing)
        raise HTTPException(
            status_code=409,
            detail="The teacher assignment changed concurrently.",
        ) from None

    session.refresh(record)
    return assignment_response(record)


def deactivate_relationship(
    session: Session,
    model: type,
    class_id: str,
    relationship_id: str,
    response_factory: Callable[[Any], Any],
    label: str,
):
    validate_document_id(class_id, "class ID")
    validate_document_id(relationship_id, f"{label} ID")
    record = session.get(model, relationship_id)
    if record is None or record.class_id != class_id:
        raise HTTPException(status_code=404, detail=f"{label} not found.")

    if record.status != "inactive":
        record.status = "inactive"
        record.updated_at = datetime.now(timezone.utc)
        session.add(record)
        session.commit()
        session.refresh(record)
    return response_factory(record)


@router.delete(
    "/admin/classes/{class_id}/teacher-assignments/{assignment_id}",
    response_model=TeacherSubjectAssignmentResponse,
)
def deactivate_teacher_assignment(
    class_id: str,
    assignment_id: str,
    session: Session = Depends(get_session),
) -> TeacherSubjectAssignmentResponse:
    return deactivate_relationship(
        session,
        ClassTeacherAssignment,
        class_id,
        assignment_id,
        assignment_response,
        "Teacher assignment",
    )


# ---------------------------------------------------------------------------
# Admin: student memberships
# ---------------------------------------------------------------------------
@router.get(
    "/admin/classes/{class_id}/memberships",
    response_model=list[StudentMembershipResponse],
)
def list_memberships(
    class_id: str, session: Session = Depends(get_session)
) -> list[StudentMembershipResponse]:
    validate_document_id(class_id, "class ID")
    if session.get(Class, class_id) is None:
        raise HTTPException(status_code=404, detail="Class not found.")
    records = session.exec(
        select(ClassMembership).where(ClassMembership.class_id == class_id)
    ).all()
    return sorted(
        (membership_response(record) for record in records),
        key=lambda item: (item.student_uid, item.id),
    )


@router.post(
    "/admin/classes/{class_id}/memberships",
    response_model=StudentMembershipResponse,
)
def create_membership(
    class_id: str,
    data: StudentMembershipCreateRequest,
    session: Session = Depends(get_session),
) -> StudentMembershipResponse:
    validate_document_id(class_id, "class ID")
    if data.class_id != class_id:
        raise HTTPException(
            status_code=422,
            detail="The membership class_id must match the requested class.",
        )
    class_record = require_active_class(session, class_id)
    validate_student_membership_eligibility(
        session, data.student_uid, class_record.grade_level
    )

    existing = session.exec(
        select(ClassMembership)
        .where(ClassMembership.class_id == class_id)
        .where(ClassMembership.student_uid == data.student_uid)
        .with_for_update()
    ).first()
    if existing is not None and existing.status == "active":
        return membership_response(existing)

    if data.status == "active":
        if class_record.capacity is not None:
            enrolled_count = active_membership_count(session, class_id)
            if enrolled_count >= class_record.capacity:
                raise HTTPException(
                    status_code=409,
                    detail=f"This class is at capacity ({class_record.capacity} students).",
                )

        other_active = session.exec(
            select(ClassMembership)
            .where(ClassMembership.student_uid == data.student_uid)
            .where(ClassMembership.status == "active")
            .where(ClassMembership.class_id != class_id)
        ).first()
        if other_active is not None:
            raise HTTPException(
                status_code=409,
                detail="The student already has an active membership in another class.",
            )

    now = datetime.now(timezone.utc)
    if existing is not None:
        if existing.status != data.status:
            existing.status = data.status
            existing.updated_at = now
            session.add(existing)
            session.commit()
            session.refresh(existing)
        return membership_response(existing)

    record = ClassMembership(
        id=str(uuid.uuid4()),
        class_id=class_id,
        student_uid=data.student_uid,
        status=data.status,
        created_at=now,
        updated_at=now,
    )
    session.add(record)
    try:
        session.commit()
    except IntegrityError:
        session.rollback()
        existing = session.exec(
            select(ClassMembership)
            .where(ClassMembership.class_id == class_id)
            .where(ClassMembership.student_uid == data.student_uid)
        ).first()
        if existing is not None and existing.status == "active":
            return membership_response(existing)
        raise HTTPException(
            status_code=409,
            detail="The student membership changed concurrently.",
        ) from None

    session.refresh(record)
    return membership_response(record)


@router.delete(
    "/admin/classes/{class_id}/memberships/{membership_id}",
    response_model=StudentMembershipResponse,
)
def deactivate_membership(
    class_id: str,
    membership_id: str,
    session: Session = Depends(get_session),
) -> StudentMembershipResponse:
    return deactivate_relationship(
        session,
        ClassMembership,
        class_id,
        membership_id,
        membership_response,
        "Student membership",
    )
