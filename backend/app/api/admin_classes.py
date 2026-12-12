import hashlib
import importlib
import json
from typing import Any, Callable

from fastapi import APIRouter, Depends, HTTPException, status
from firebase_admin import auth as firebase_auth, firestore
from google.api_core.exceptions import AlreadyExists, NotFound
from google.cloud.firestore_v1 import FieldFilter, SERVER_TIMESTAMP

from app.api.auth import require_admin, verify_firebase_token
from app.services.class_constraints import (
    ADVISER_KEY_COLLECTION,
    CLASS_KEY_COLLECTION,
    adviser_key_id,
    class_key_id,
)
from app.services.school_year import current_school_year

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

CLASS_COLLECTION = "classes"
USER_COLLECTION = "users"
SUBJECT_COLLECTION = "subjects"
ASSIGNMENT_COLLECTION = "class_teacher_assignments"
MEMBERSHIP_COLLECTION = "class_memberships"


def get_database():
    return firestore.client()


def validate_document_id(value: str, label: str) -> str:
    if (
        not value
        or len(value.encode("utf-8")) > 1500
        or "/" in value
        or value in {".", ".."}
        or (value.startswith("__") and value.endswith("__"))
    ):
        raise HTTPException(status_code=422, detail=f"Invalid {label}.")
    return value


def document_data(snapshot: Any, label: str) -> dict[str, Any]:
    if not snapshot.exists:
        raise HTTPException(status_code=404, detail=f"{label} not found.")
    return snapshot.to_dict() or {}


def class_response(document_id: str, data: dict[str, Any]) -> ClassResponse:
    try:
        response_data = dict(data)
        response_data.setdefault("school_year", current_school_year())
        response_data.setdefault("capacity", None)
        return ClassResponse.model_validate(response_data | {"id": document_id})
    except (TypeError, ValueError):
        raise HTTPException(
            status_code=500,
            detail="Stored class data is invalid.",
        ) from None


def class_constraint_refs(database, class_data: dict[str, Any]):
    school_year = class_data.get("school_year") or current_school_year()
    refs = [
        database.collection(CLASS_KEY_COLLECTION).document(
            class_key_id(
                class_data["grade_level"],
                class_data["section"],
                school_year,
            )
        )
    ]
    teacher_uid = class_data.get("lead_teacher_uid")
    if class_data.get("status") == "active" and teacher_uid:
        refs.append(
            database.collection(ADVISER_KEY_COLLECTION).document(
                adviser_key_id(school_year, teacher_uid)
            )
        )
    return refs


def validate_class_constraints(
    database,
    transaction,
    class_data: dict[str, Any],
    current_class_id: str | None = None,
) -> None:
    school_year = class_data.get("school_year") or current_school_year()
    class_snapshots = transaction.get(database.collection(CLASS_COLLECTION))
    for snapshot in class_snapshots:
        if snapshot.id == current_class_id:
            continue
        existing = snapshot.to_dict() or {}
        existing_year = existing.get("school_year") or current_school_year()
        if (
            existing.get("grade_level") == class_data.get("grade_level")
            and str(existing.get("section", "")).strip().casefold()
            == str(class_data.get("section", "")).strip().casefold()
            and existing_year == school_year
        ):
            raise HTTPException(
                status_code=409,
                detail=(
                    f"A section named '{class_data['section']}' already exists "
                    f"in {class_data['grade_level']} for {school_year}."
                ),
            )
        if (
            class_data.get("status") == "active"
            and class_data.get("lead_teacher_uid")
            and existing.get("status") == "active"
            and existing.get("lead_teacher_uid") == class_data["lead_teacher_uid"]
            and existing_year == school_year
        ):
            raise HTTPException(
                status_code=409,
                detail=(
                    f"This teacher is already an adviser of "
                    f"{existing.get('grade_level', 'another grade')} - "
                    f"{existing.get('section', 'another section')} for {school_year}."
                ),
            )

    marker_refs = class_constraint_refs(database, class_data)
    marker_snapshots = [
        (reference, reference.get(transaction=transaction))
        for reference in marker_refs
    ]
    for _, snapshot in marker_snapshots:
        marker = snapshot.to_dict() or {} if snapshot.exists else {}
        if marker.get("class_id") and marker.get("class_id") != current_class_id:
            raise HTTPException(
                status_code=409,
                detail="A conflicting class or adviser assignment already exists.",
            )

    old_refs = []
    if current_class_id:
        current_snapshot = database.collection(CLASS_COLLECTION).document(
            current_class_id
        ).get(transaction=transaction)
        if current_snapshot.exists:
            old_refs = class_constraint_refs(
                database,
                current_snapshot.to_dict() or {},
            )
    new_ref_ids = {reference.id for reference in marker_refs}
    old_marker_snapshots = [
        (reference, reference.get(transaction=transaction))
        for reference in old_refs
    ]

    for reference, snapshot in marker_snapshots:
        marker = snapshot.to_dict() or {} if snapshot.exists else {}
        if not snapshot.exists:
            transaction.create(reference, {"class_id": current_class_id})
        elif marker.get("class_id") == current_class_id and not current_class_id:
            raise HTTPException(
                status_code=409,
                detail="A conflicting class or adviser assignment already exists.",
            )

    for reference, snapshot in old_marker_snapshots:
        marker = snapshot.to_dict() or {} if snapshot.exists else {}
        if (
            reference.id not in new_ref_ids
            and snapshot.exists
            and marker.get("class_id") == current_class_id
        ):
            transaction.delete(reference)


def active_membership_count(database, class_id: str, transaction=None) -> int:
    query = database.collection(MEMBERSHIP_COLLECTION).where(
        filter=FieldFilter("class_id", "==", class_id)
    )
    snapshots = transaction.get(query) if transaction else query.stream()
    return len(
        {
            membership.get("student_uid")
            for snapshot in snapshots
            if (membership := (snapshot.to_dict() or {})).get("status") == "active"
            and isinstance(membership.get("student_uid"), str)
        }
    )


def assignment_response(
    document_id: str,
    data: dict[str, Any],
) -> TeacherSubjectAssignmentResponse:
    try:
        return TeacherSubjectAssignmentResponse.model_validate(data | {"id": document_id})
    except (TypeError, ValueError):
        raise HTTPException(
            status_code=500,
            detail="Stored teacher assignment data is invalid.",
        ) from None


def membership_response(
    document_id: str,
    data: dict[str, Any],
) -> StudentMembershipResponse:
    try:
        return StudentMembershipResponse.model_validate(data | {"id": document_id})
    except (TypeError, ValueError):
        raise HTTPException(
            status_code=500,
            detail="Stored student membership data is invalid.",
        ) from None


def validate_account(database, uid: str, expected_role: str) -> dict[str, Any]:
    validate_document_id(uid, "account ID")
    profile_snapshot = database.collection(USER_COLLECTION).document(uid).get()
    if not profile_snapshot.exists:
        raise HTTPException(
            status_code=422,
            detail=(
                f"This {expected_role}'s profile is incomplete."
                if expected_role == "teacher"
                else "The user profile is incomplete."
            ),
        )
    profile = profile_snapshot.to_dict() or {}

    try:
        account = firebase_auth.get_user(uid)
    except firebase_auth.UserNotFoundError:
        raise HTTPException(status_code=404, detail="User account not found.") from None

    claims = account.custom_claims or {}
    if (
        account.disabled
        or profile.get("status") != "active"
        or profile.get("role") != expected_role
        or claims.get("role") != expected_role
    ):
        raise HTTPException(
            status_code=422,
            detail=f"An active {expected_role} account is required.",
        )
    return profile


def validate_student_membership_eligibility(
    database,
    uid: str,
    grade_level: str,
) -> dict[str, Any]:
    validate_document_id(uid, "account ID")
    try:
        account = firebase_auth.get_user(uid)
    except firebase_auth.UserNotFoundError:
        raise HTTPException(status_code=404, detail="User account not found.") from None

    profile_snapshot = database.collection(USER_COLLECTION).document(uid).get()
    profile = document_data(profile_snapshot, "User account")
    claims = account.custom_claims or {}
    if (
        account.disabled
        or claims.get("role") != "student"
        or profile.get("role") != "student"
        or profile.get("status") != "active"
        or profile.get("grade_level") != grade_level
    ):
        raise HTTPException(
            status_code=403,
            detail="An active student account registered for this grade is required.",
        )
    return profile


def require_active_class(database, class_id: str) -> dict[str, Any]:
    validate_document_id(class_id, "class ID")
    snapshot = database.collection(CLASS_COLLECTION).document(class_id).get()
    class_data = document_data(snapshot, "Class")
    if class_data.get("status") != "active":
        raise HTTPException(
            status_code=409,
            detail="The class is inactive and cannot accept new assignments or members.",
        )
    return class_data


def relationship_document_id(prefix: str, *parts: str) -> str:
    encoded = json.dumps(parts, ensure_ascii=False, separators=(",", ":")).encode(
        "utf-8"
    )
    return f"{prefix}_{hashlib.sha256(encoded).hexdigest()}"


def validate_path_class_id(class_id: str) -> None:
    validate_document_id(class_id, "class ID")


def validate_class_schedule(
    database,
    status_value: str,
    grade_level: str,
    schedule: list[dict[str, Any]],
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

        subject_snapshot = (
            database.collection(SUBJECT_COLLECTION)
            .document(entry["subject_id"])
            .get()
        )
        subject = document_data(subject_snapshot, "Subject")
        validate_account(database, entry["teacher_uid"], "teacher")
        validate_teacher_subject(subject, entry["teacher_uid"])
        validate_subject_class(subject, grade_level)


def validate_subject_class(subject: dict[str, Any], grade_level: str) -> None:
    grade_levels = subject.get("grade_levels", [])
    if not isinstance(grade_levels, (list, tuple)) or grade_level not in grade_levels:
        raise HTTPException(
            status_code=422,
            detail="The subject is not available for this class's grade level.",
        )


@teacher_router.get("/teacher/classes")
def list_teacher_classes(
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    include_students: bool = True,
) -> list[dict[str, Any]]:
    teacher_uid = decoded_token.get("uid")
    if decoded_token.get("role") != "teacher":
        raise HTTPException(status_code=403, detail="Insufficient permissions.")
    if not isinstance(teacher_uid, str) or not teacher_uid:
        raise HTTPException(status_code=401, detail="Invalid Firebase ID token.")

    validate_document_id(teacher_uid, "teacher ID")
    database = get_database()
    validate_account(database, teacher_uid, "teacher")

    class_ids: set[str] = set()
    for document in database.collection(CLASS_COLLECTION).stream():
        class_data = document.to_dict() or {}
        if class_data.get("status") == "active" and class_data.get("lead_teacher_uid") == teacher_uid:
            class_ids.add(document.id)

    for document in database.collection(ASSIGNMENT_COLLECTION).where(
        filter=FieldFilter("teacher_uid", "==", teacher_uid)
    ).stream():
        assignment_data = document.to_dict() or {}
        if assignment_data.get("status") == "active":
            class_id = assignment_data.get("class_id")
            if isinstance(class_id, str):
                class_ids.add(class_id)

    teacher_classes: list[dict[str, Any]] = []
    for class_id in sorted(class_ids):
        class_snapshot = database.collection(CLASS_COLLECTION).document(class_id).get()
        if not class_snapshot.exists:
            continue
        class_data = class_snapshot.to_dict() or {}
        if class_data.get("status") != "active":
            continue

        assignment_records = [
            record.to_dict() or {}
            for record in database.collection(ASSIGNMENT_COLLECTION)
            .where(filter=FieldFilter("class_id", "==", class_id))
            .stream()
        ]
        subject_entries: list[dict[str, Any]] = []
        seen_subject_ids: set[str] = set()
        for assignment in assignment_records:
            if (
                assignment.get("status") != "active"
                or assignment.get("teacher_uid") != teacher_uid
            ):
                continue
            subject_id = assignment.get("subject_id")
            if not isinstance(subject_id, str) or not subject_id:
                continue
            if subject_id in seen_subject_ids:
                continue
            seen_subject_ids.add(subject_id)

            subject_snapshot = (
                database.collection(SUBJECT_COLLECTION).document(subject_id).get()
            )
            if not subject_snapshot.exists:
                continue
            subject_data = subject_snapshot.to_dict() or {}
            teacher_uids = subject_data.get("teacher_ids", [])
            grade_levels = subject_data.get("grade_levels", [])
            if (
                subject_data.get("status") != "active"
                or not isinstance(teacher_uids, (list, tuple))
                or teacher_uid not in teacher_uids
                or not isinstance(grade_levels, (list, tuple))
                or class_data.get("grade_level") not in grade_levels
            ):
                continue
            subject_entries.append(
                {
                    "id": subject_id,
                    "name": subject_data.get("name", ""),
                    "code": subject_data.get("code", ""),
                    "teacher_uids": list(subject_data.get("teacher_ids", [])),
                }
            )

        if not subject_entries and class_data.get("lead_teacher_uid") != teacher_uid:
            continue

        membership_records = [
            record.to_dict() or {}
            for record in database.collection(MEMBERSHIP_COLLECTION)
            .where(filter=FieldFilter("class_id", "==", class_id))
            .stream()
        ]
        students: list[dict[str, Any]] = []
        seen_student_uids: set[str] = set()
        active_student_uids: set[str] = set()
        for membership in membership_records:
            if membership.get("status") != "active":
                continue
            student_uid = membership.get("student_uid")
            if (
                not isinstance(student_uid, str)
                or not student_uid
                or student_uid in seen_student_uids
            ):
                continue
            seen_student_uids.add(student_uid)
            active_student_uids.add(student_uid)
            if not include_students:
                continue
            profile_snapshot = database.collection(USER_COLLECTION).document(student_uid).get()
            profile = profile_snapshot.to_dict() or {}
            students.append(
                {
                    "uid": student_uid,
                    "name": profile.get("name") or profile.get("display_name") or student_uid,
                    "grade_level": profile.get("grade_level"),
                    "section": profile.get("section"),
                }
            )

        teacher_classes.append(
            {
                "id": class_id,
                "name": class_data.get("name", ""),
                "grade_level": class_data.get("grade_level", ""),
                "section": class_data.get("section", ""),
                "status": class_data.get("status", "active"),
                "lead_teacher_uid": class_data.get("lead_teacher_uid"),
                "is_adviser": class_data.get("lead_teacher_uid") == teacher_uid,
                "student_count": len(active_student_uids),
                "students": students,
                "assigned_subjects": subject_entries,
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


@router.get("/admin/classes", response_model=list[ClassResponse])
def list_classes() -> list[ClassResponse]:
    database = get_database()
    classes = [
        class_response(document.id, document.to_dict() or {})
        for document in database.collection(CLASS_COLLECTION).stream()
    ]
    return sorted(
        classes,
        key=lambda item: (item.grade_level.casefold(), item.section.casefold(), item.id),
    )


@router.post(
    "/admin/classes",
    response_model=ClassResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_class(data: ClassCreateRequest) -> ClassResponse:
    database = get_database()
    if data.lead_teacher_uid is not None:
        validate_account(database, data.lead_teacher_uid, "teacher")

    class_ref = database.collection(CLASS_COLLECTION).document()
    class_data = data.model_dump()
    validate_class_schedule(
        database,
        class_data["status"],
        class_data["grade_level"],
        class_data["schedule"],
    )
    class_data.update(
        {
            "created_at": SERVER_TIMESTAMP,
            "updated_at": SERVER_TIMESTAMP,
        }
    )

    @firestore.transactional
    def save_class(transaction):
        validate_class_constraints(
            database,
            transaction,
            class_data,
            current_class_id=class_ref.id,
        )
        transaction.create(class_ref, class_data)

    try:
        save_class(database.transaction())
    except AlreadyExists:
        raise HTTPException(
            status_code=409,
            detail="A conflicting class or adviser assignment was saved concurrently.",
        ) from None

    return class_response(class_ref.id, class_ref.get().to_dict() or {})


@router.get("/admin/classes/{class_id}", response_model=ClassResponse)
def get_class(class_id: str) -> ClassResponse:
    validate_path_class_id(class_id)
    database = get_database()
    snapshot = database.collection(CLASS_COLLECTION).document(class_id).get()
    return class_response(class_id, document_data(snapshot, "Class"))


@router.patch("/admin/classes/{class_id}", response_model=ClassResponse)
def update_class(class_id: str, data: ClassUpdateRequest) -> ClassResponse:
    validate_path_class_id(class_id)
    database = get_database()
    class_ref = database.collection(CLASS_COLLECTION).document(class_id)
    changes = data.model_dump(exclude_unset=True)
    if "lead_teacher_uid" in changes and changes["lead_teacher_uid"] is not None:
        validate_account(database, changes["lead_teacher_uid"], "teacher")

    @firestore.transactional
    def save_class(transaction):
        current_snapshot = class_ref.get(transaction=transaction)
        current_data = document_data(current_snapshot, "Class")
        updated_data = current_data | changes
        updated_data.setdefault("school_year", current_school_year())
        updated_data.setdefault("capacity", None)
        if "section" in changes or "grade_level" in changes:
            updated_data["name"] = (
                f"{updated_data['grade_level']} - {updated_data['section']}"
            )

        if "schedule" in changes or "grade_level" in changes:
            schedule = changes.get("schedule", current_data.get("schedule", []))
            schedule = [
                item.model_dump() if isinstance(item, ClassScheduleEntry) else item
                for item in schedule
            ]
            validate_class_schedule(
                database,
                updated_data.get("status", "active"),
                updated_data.get("grade_level", ""),
                schedule,
            )
            if "schedule" in changes:
                updated_data["schedule"] = schedule
                changes["schedule"] = schedule

        if "capacity" in changes and changes["capacity"] is not None:
            enrolled_count = active_membership_count(
                database,
                class_id,
                transaction,
            )
            if changes["capacity"] < enrolled_count:
                raise HTTPException(
                    status_code=422,
                    detail=(
                        f"Capacity cannot be lower than the {enrolled_count} "
                        "students already enrolled."
                    ),
                )

        validate_class_constraints(
            database,
            transaction,
            updated_data,
            current_class_id=class_id,
        )
        changes["updated_at"] = SERVER_TIMESTAMP
        transaction.update(class_ref, changes)
        return updated_data | {"updated_at": SERVER_TIMESTAMP}

    try:
        save_class(database.transaction())
    except NotFound:
        raise HTTPException(status_code=404, detail="Class not found.") from None
    except AlreadyExists:
        raise HTTPException(
            status_code=409,
            detail="A conflicting class or adviser assignment was saved concurrently.",
        ) from None

    updated_data = class_ref.get().to_dict() or {}
    return class_response(class_id, updated_data)


def validate_assignment_request(
    database,
    class_id: str,
    data: TeacherSubjectAssignmentCreateRequest,
) -> None:
    if data.class_id != class_id:
        raise HTTPException(
            status_code=422,
            detail="The assignment class_id must match the requested class.",
        )
    class_data = require_active_class(database, class_id)
    validate_document_id(data.subject_id, "subject ID")
    subject_snapshot = (
        database.collection(SUBJECT_COLLECTION).document(data.subject_id).get()
    )
    subject = document_data(subject_snapshot, "Subject")
    validate_account(database, data.teacher_uid, "teacher")

    validate_teacher_subject(subject, data.teacher_uid)
    validate_subject_class(subject, class_data.get("grade_level", ""))


def validate_teacher_subject(subject: dict[str, Any], teacher_uid: str) -> None:
    teacher_ids = subject.get("teacher_ids", [])
    if subject.get("status") != "active":
        raise HTTPException(status_code=422, detail="An active subject is required.")
    if not isinstance(teacher_ids, (list, tuple)) or teacher_uid not in teacher_ids:
        raise HTTPException(
            status_code=422,
            detail="The teacher is not assigned to this subject.",
        )


def require_active_class_data(class_data: dict[str, Any]) -> None:
    if class_data.get("status") != "active":
        raise HTTPException(
            status_code=409,
            detail="The class is inactive and cannot accept new assignments or members.",
        )


@router.get(
    "/admin/classes/{class_id}/teacher-assignments",
    response_model=list[TeacherSubjectAssignmentResponse],
)
def list_teacher_assignments(class_id: str) -> list[TeacherSubjectAssignmentResponse]:
    validate_path_class_id(class_id)
    database = get_database()
    class_snapshot = database.collection(CLASS_COLLECTION).document(class_id).get()
    document_data(class_snapshot, "Class")
    assignments = [
        assignment_response(document.id, document.to_dict() or {})
        for document in database.collection(ASSIGNMENT_COLLECTION)
        .where(filter=FieldFilter("class_id", "==", class_id))
        .stream()
    ]
    return sorted(
        assignments,
        key=lambda item: (item.subject_id, item.teacher_uid, item.id),
    )


@router.get(
    "/admin/teacher-assignments",
    response_model=list[TeacherSubjectAssignmentResponse],
)
def list_all_teacher_assignments() -> list[TeacherSubjectAssignmentResponse]:
    database = get_database()
    assignments = [
        assignment_response(document.id, document.to_dict() or {})
        for document in database.collection(ASSIGNMENT_COLLECTION).stream()
    ]
    return sorted(
        assignments,
        key=lambda item: (
            item.teacher_uid,
            item.class_id,
            item.subject_id,
            item.id,
        ),
    )


@router.post(
    "/admin/classes/{class_id}/teacher-assignments",
    response_model=TeacherSubjectAssignmentResponse,
)
def create_teacher_assignment(
    class_id: str,
    data: TeacherSubjectAssignmentCreateRequest,
) -> TeacherSubjectAssignmentResponse:
    validate_path_class_id(class_id)
    database = get_database()
    validate_assignment_request(database, class_id, data)

    assignment_id = relationship_document_id(
        "tsa",
        class_id,
        data.subject_id,
        data.teacher_uid,
    )
    assignment_ref = database.collection(ASSIGNMENT_COLLECTION).document(assignment_id)
    try:
        @firestore.transactional
        def save_assignment(transaction):
            class_ref = database.collection(CLASS_COLLECTION).document(class_id)
            class_data = document_data(
                class_ref.get(transaction=transaction),
                "Class",
            )
            require_active_class_data(class_data)

            subject_ref = database.collection(SUBJECT_COLLECTION).document(
                data.subject_id
            )
            subject = document_data(
                subject_ref.get(transaction=transaction),
                "Subject",
            )
            validate_teacher_subject(subject, data.teacher_uid)
            validate_subject_class(subject, class_data.get("grade_level", ""))

            profile_ref = database.collection(USER_COLLECTION).document(
                data.teacher_uid
            )
            profile = document_data(
                profile_ref.get(transaction=transaction),
                "User account",
            )
            if profile.get("role") != "teacher" or profile.get("status") != "active":
                raise HTTPException(
                    status_code=422,
                    detail="An active teacher account is required.",
                )

            existing_snapshot = assignment_ref.get(transaction=transaction)
            conflicting = [
                snapshot
                for snapshot in transaction.get(
                    database.collection(ASSIGNMENT_COLLECTION)
                )
                if data.status == "active"
                and (snapshot.to_dict() or {}).get("class_id") == class_id
                and (snapshot.to_dict() or {}).get("subject_id") == data.subject_id
                and (snapshot.to_dict() or {}).get("status") == "active"
                and snapshot.id != assignment_id
            ]
            if conflicting:
                raise HTTPException(
                    status_code=409,
                    detail="This subject is already assigned to another teacher in this section.",
                )

            if existing_snapshot.exists:
                existing_data = existing_snapshot.to_dict() or {}
                if existing_data.get("status") == data.status:
                    return
                transaction.update(
                    assignment_ref,
                    {"status": data.status, "updated_at": SERVER_TIMESTAMP},
                )
                return

            assignment_data = data.model_dump()
            assignment_data.update(
                {
                    "created_at": SERVER_TIMESTAMP,
                    "updated_at": SERVER_TIMESTAMP,
                }
            )
            transaction.create(assignment_ref, assignment_data)

        save_assignment(database.transaction())
    except AlreadyExists:
        concurrent_data = assignment_ref.get().to_dict() or {}
        if concurrent_data.get("status") == "active":
            return assignment_response(assignment_id, concurrent_data)
        raise HTTPException(
            status_code=409,
            detail="The teacher assignment changed concurrently.",
        ) from None
    return assignment_response(assignment_id, assignment_ref.get().to_dict() or {})


def deactivate_relationship(
    database,
    collection_name: str,
    class_id: str,
    relationship_id: str,
    response_factory: Callable[[str, dict[str, Any]], Any],
    label: str,
):
    validate_path_class_id(class_id)
    validate_document_id(relationship_id, f"{label} ID")
    relationship_ref = database.collection(collection_name).document(relationship_id)
    relationship_data = document_data(relationship_ref.get(), label)
    if relationship_data.get("class_id") != class_id:
        raise HTTPException(status_code=404, detail=f"{label} not found.")

    if relationship_data.get("status") != "inactive":
        relationship_ref.update(
            {"status": "inactive", "updated_at": SERVER_TIMESTAMP}
        )
        relationship_data = relationship_ref.get().to_dict() or relationship_data
    return response_factory(relationship_id, relationship_data)


@router.delete(
    "/admin/classes/{class_id}/teacher-assignments/{assignment_id}",
    response_model=TeacherSubjectAssignmentResponse,
)
def deactivate_teacher_assignment(
    class_id: str,
    assignment_id: str,
) -> TeacherSubjectAssignmentResponse:
    return deactivate_relationship(
        get_database(),
        ASSIGNMENT_COLLECTION,
        class_id,
        assignment_id,
        assignment_response,
        "Teacher assignment",
    )


@router.get(
    "/admin/classes/{class_id}/memberships",
    response_model=list[StudentMembershipResponse],
)
def list_memberships(class_id: str) -> list[StudentMembershipResponse]:
    validate_path_class_id(class_id)
    database = get_database()
    class_snapshot = database.collection(CLASS_COLLECTION).document(class_id).get()
    document_data(class_snapshot, "Class")
    memberships = [
        membership_response(document.id, document.to_dict() or {})
        for document in database.collection(MEMBERSHIP_COLLECTION)
        .where(filter=FieldFilter("class_id", "==", class_id))
        .stream()
    ]
    return sorted(memberships, key=lambda item: (item.student_uid, item.id))


@router.post(
    "/admin/classes/{class_id}/memberships",
    response_model=StudentMembershipResponse,
)
def create_membership(
    class_id: str,
    data: StudentMembershipCreateRequest,
) -> StudentMembershipResponse:
    validate_path_class_id(class_id)
    if data.class_id != class_id:
        raise HTTPException(
            status_code=422,
            detail="The membership class_id must match the requested class.",
        )
    database = get_database()
    class_data = require_active_class(database, class_id)
    validate_student_membership_eligibility(
        database,
        data.student_uid,
        class_data.get("grade_level"),
    )

    membership_id = relationship_document_id(
        "mem",
        class_id,
        data.student_uid,
    )
    membership_ref = database.collection(MEMBERSHIP_COLLECTION).document(membership_id)
    try:
        @firestore.transactional
        def save_membership(transaction):
            class_ref = database.collection(CLASS_COLLECTION).document(class_id)
            class_data = document_data(
                class_ref.get(transaction=transaction),
                "Class",
            )
            require_active_class_data(class_data)

            profile_ref = database.collection(USER_COLLECTION).document(
                data.student_uid
            )
            profile = document_data(
                profile_ref.get(transaction=transaction),
                "User account",
            )
            if (
                profile.get("role") != "student"
                or profile.get("status") != "active"
                or profile.get("grade_level") != class_data.get("grade_level")
            ):
                raise HTTPException(
                    status_code=403,
                    detail="An active student account registered for this grade is required.",
                )

            existing_snapshot = membership_ref.get(transaction=transaction)
            existing_data = (
                existing_snapshot.to_dict() or {} if existing_snapshot.exists else {}
            )
            if existing_data.get("status") == "active":
                return

            if data.status == "active":
                capacity = class_data.get("capacity")
                if (
                    capacity is not None
                    and active_membership_count(
                        database,
                        class_id,
                        transaction,
                    )
                    >= capacity
                ):
                    raise HTTPException(
                        status_code=409,
                        detail=f"This class is at capacity ({capacity} students).",
                    )

                memberships_query = database.collection(MEMBERSHIP_COLLECTION).where(
                    filter=FieldFilter("student_uid", "==", data.student_uid)
                )
                active_memberships = transaction.get(memberships_query)
                if any(
                    (membership.to_dict() or {}).get("status") == "active"
                    and (membership.to_dict() or {}).get("class_id") != class_id
                    for membership in active_memberships
                ):
                    raise HTTPException(
                        status_code=409,
                        detail="The student already has an active membership in another class.",
                    )

            if existing_snapshot.exists:
                if existing_data.get("status") == data.status:
                    return
                transaction.update(
                    membership_ref,
                    {"status": data.status, "updated_at": SERVER_TIMESTAMP},
                )
                return

            membership_data = data.model_dump()
            membership_data.update(
                {
                    "created_at": SERVER_TIMESTAMP,
                    "updated_at": SERVER_TIMESTAMP,
                }
            )
            transaction.create(membership_ref, membership_data)

        save_membership(database.transaction())
    except AlreadyExists:
        concurrent_data = membership_ref.get().to_dict() or {}
        if concurrent_data.get("status") == "active":
            return membership_response(membership_id, concurrent_data)
        raise HTTPException(
            status_code=409,
            detail="The student membership changed concurrently.",
        ) from None
    return membership_response(membership_id, membership_ref.get().to_dict() or {})


@router.delete(
    "/admin/classes/{class_id}/memberships/{membership_id}",
    response_model=StudentMembershipResponse,
)
def deactivate_membership(
    class_id: str,
    membership_id: str,
) -> StudentMembershipResponse:
    return deactivate_relationship(
        get_database(),
        MEMBERSHIP_COLLECTION,
        class_id,
        membership_id,
        membership_response,
        "Student membership",
    )
