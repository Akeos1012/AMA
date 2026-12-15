"""Activities (#32): teacher-posted work students submit text and files for,
and the teacher's view of submissions with grading (#34)."""

import uuid
from datetime import datetime, timezone

from fastapi import HTTPException, UploadFile
from sqlmodel import Session, select

from app.db.models import (
    Activity,
    ActivityFile,
    ActivitySubmission,
    Class,
    ClassMembership,
    User,
)
from app.models.activity import (
    ActivityCreateRequest,
    ActivityFileResponse,
    ActivityResponse,
    ActivityUpdateRequest,
    GradeRequest,
    StudentActivityResponse,
    SubmissionResponse,
    SubmissionRosterResponse,
    SubmissionRosterRow,
)
from app.services import file_storage
from app.services.lesson_access_service import (
    has_active_assignment,
    module_audience_class_ids,
    require_active_subject,
    student_active_class_ids,
    teacher_can_manage_lesson,
)
from app.services.module_service import require_lesson_module_match
from app.services.section_service import (
    delete_sections,
    get_sections,
    normalize_sections,
    owners_in_sections,
    require_teacher_sections,
    set_sections,
)
from app.validation.lesson_validation import validate_document_id

MAX_TEXT_RESPONSE = 20000


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _aware(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value


# ---------------------------------------------------------------------------
# Responses
# ---------------------------------------------------------------------------
def _file_response(record: ActivityFile) -> ActivityFileResponse:
    return ActivityFileResponse(
        id=record.id,
        original_name=record.original_name,
        content_type=record.content_type,
        size_bytes=record.size_bytes,
        created_at=_aware(record.created_at),
    )


def _files(session: Session, activity_id: str, submission_id: str | None) -> list[ActivityFile]:
    statement = select(ActivityFile).where(ActivityFile.activity_id == activity_id)
    statement = statement.where(
        ActivityFile.submission_id == submission_id
        if submission_id is not None
        else ActivityFile.submission_id.is_(None)
    )
    return sorted(session.exec(statement).all(), key=lambda item: _aware(item.created_at))


def _is_late(activity: Activity, submission: ActivitySubmission) -> bool:
    due = _aware(activity.due_at)
    return due is not None and _aware(submission.submitted_at) > due


def _submission_response(
    session: Session, activity: Activity, submission: ActivitySubmission
) -> SubmissionResponse:
    return SubmissionResponse(
        id=submission.id,
        text_response=submission.text_response,
        submitted_at=_aware(submission.submitted_at),
        late=_is_late(activity, submission),
        files=[_file_response(item) for item in _files(session, activity.id, submission.id)],
        score=submission.score,
        feedback=submission.feedback,
        graded_at=_aware(submission.graded_at),
    )


def _activity_response(session: Session, activity: Activity) -> ActivityResponse:
    submissions = session.exec(
        select(ActivitySubmission).where(ActivitySubmission.activity_id == activity.id)
    ).all()
    return ActivityResponse(
        id=activity.id,
        teacher_id=activity.teacher_id,
        subject_id=activity.subject_id,
        class_id=activity.class_id,
        class_ids=get_sections(session, "activity", activity.id, activity.class_id),
        module_id=activity.module_id,
        title=activity.title,
        instructions=activity.instructions,
        due_at=_aware(activity.due_at),
        points=activity.points,
        allow_late_submissions=activity.allow_late_submissions,
        status=activity.status,
        published_at=_aware(activity.published_at),
        created_at=_aware(activity.created_at),
        updated_at=_aware(activity.updated_at or activity.created_at),
        attachments=[_file_response(item) for item in _files(session, activity.id, None)],
        submitted_count=len(submissions),
        graded_count=sum(1 for item in submissions if item.graded_at is not None),
    )


# ---------------------------------------------------------------------------
# Teacher side
# ---------------------------------------------------------------------------
def _teacher_activity(session: Session, activity_id: str, teacher_uid: str) -> Activity:
    validate_document_id(activity_id, "activity ID")
    activity = session.get(Activity, activity_id)
    if activity is None or activity.teacher_id != teacher_uid:
        raise HTTPException(status_code=404, detail="Activity not found.")
    if not teacher_can_manage_lesson(session, teacher_uid, activity.class_id, activity.subject_id):
        raise HTTPException(status_code=403, detail="You are not authorized to manage this activity.")
    return activity


def _check_module(
    session: Session, teacher_uid: str, module_id: str | None, subject_id: str, class_ids: list[str]
) -> None:
    if module_id is not None:
        require_lesson_module_match(session, module_id, teacher_uid, subject_id, class_ids)


def create_activity(
    session: Session, teacher_uid: str, data: ActivityCreateRequest
) -> ActivityResponse:
    validate_document_id(data.subject_id, "subject ID")
    class_ids = normalize_sections(data.class_id, data.class_ids)
    require_teacher_sections(session, teacher_uid, data.subject_id, class_ids)
    _check_module(session, teacher_uid, data.module_id, data.subject_id, class_ids)

    now = utc_now()
    activity = Activity(
        id=str(uuid.uuid4()),
        teacher_id=teacher_uid,
        subject_id=data.subject_id,
        class_id=class_ids[0],
        module_id=data.module_id,
        title=data.title,
        instructions=(data.instructions or "").strip() or None,
        due_at=data.due_at,
        points=data.points,
        allow_late_submissions=data.allow_late_submissions,
        status="draft",
        created_at=now,
        updated_at=now,
    )
    session.add(activity)
    session.flush()
    set_sections(session, "activity", activity.id, class_ids)
    session.commit()
    session.refresh(activity)
    return _activity_response(session, activity)


def list_teacher_activities(session: Session, teacher_uid: str) -> list[ActivityResponse]:
    activities = session.exec(select(Activity).where(Activity.teacher_id == teacher_uid)).all()
    visible = [
        item
        for item in activities
        if teacher_can_manage_lesson(session, teacher_uid, item.class_id, item.subject_id)
    ]
    visible.sort(key=lambda item: _aware(item.created_at), reverse=True)
    return [_activity_response(session, item) for item in visible]


def update_activity(
    session: Session, teacher_uid: str, activity_id: str, data: ActivityUpdateRequest
) -> ActivityResponse:
    activity = _teacher_activity(session, activity_id, teacher_uid)
    changes = data.model_dump(exclude_unset=True)
    if "title" in changes and changes["title"] is None:
        raise HTTPException(status_code=422, detail="title cannot be null.")
    if "points" in changes and changes["points"] is None:
        raise HTTPException(status_code=422, detail="points cannot be null.")

    if "points" in changes:
        top = session.exec(
            select(ActivitySubmission.score)
            .where(ActivitySubmission.activity_id == activity.id)
            .where(ActivitySubmission.score.is_not(None))
        ).all()
        if top and max(top) > changes["points"]:
            raise HTTPException(
                status_code=409,
                detail="Points cannot go below a score you already gave.",
            )

    class_ids = get_sections(session, "activity", activity.id, activity.class_id)
    if changes.get("class_ids") is not None:
        primary = activity.class_id if activity.class_id in changes["class_ids"] else None
        class_ids = normalize_sections(primary, changes["class_ids"])
        require_teacher_sections(session, teacher_uid, activity.subject_id, class_ids)
        activity.class_id = class_ids[0]
        set_sections(session, "activity", activity.id, class_ids)
    changes.pop("class_ids", None)

    module_id = changes.get("module_id", activity.module_id)
    _check_module(session, teacher_uid, module_id, activity.subject_id, class_ids)

    if "instructions" in changes:
        changes["instructions"] = (changes["instructions"] or "").strip() or None
    if changes.get("allow_late_submissions") is None:
        changes.pop("allow_late_submissions", None)
    for field, value in changes.items():
        setattr(activity, field, value)
    activity.updated_at = utc_now()
    session.add(activity)
    session.commit()
    session.refresh(activity)
    return _activity_response(session, activity)


def set_activity_status(
    session: Session, teacher_uid: str, activity_id: str, published: bool
) -> ActivityResponse:
    activity = _teacher_activity(session, activity_id, teacher_uid)
    now = utc_now()
    activity.status = "published" if published else "draft"
    activity.published_at = now if published else None
    activity.updated_at = now
    session.add(activity)
    session.commit()
    session.refresh(activity)
    return _activity_response(session, activity)


def delete_activity(session: Session, teacher_uid: str, activity_id: str) -> None:
    activity = _teacher_activity(session, activity_id, teacher_uid)
    has_submissions = session.exec(
        select(ActivitySubmission.id).where(ActivitySubmission.activity_id == activity.id).limit(1)
    ).first()
    if has_submissions is not None:
        raise HTTPException(
            status_code=409,
            detail="An activity with student submissions cannot be deleted. Unpublish it instead.",
        )
    keys = []
    for record in _files(session, activity.id, None):
        keys.append(record.storage_key)
        session.delete(record)
    delete_sections(session, "activity", activity.id)
    session.flush()
    session.delete(activity)
    session.commit()
    for key in keys:
        file_storage.delete_stored(key)


async def _store_files(
    session: Session,
    activity: Activity,
    submission_id: str | None,
    uploaded_by: str,
    uploads: list[UploadFile],
    existing_count: int,
) -> list[str]:
    """Save uploads to disk and add their rows (caller commits). Returns keys
    written so the caller can remove them if the commit fails."""
    if existing_count + len(uploads) > file_storage.MAX_FILES:
        raise HTTPException(
            status_code=422,
            detail=f"You can attach at most {file_storage.MAX_FILES} files.",
        )
    for upload in uploads:  # reject bad types before writing anything
        file_storage.check_type(upload.filename or "")
    written: list[str] = []
    try:
        for upload in uploads:
            key, name, content_type, size = await file_storage.save_upload(upload)
            written.append(key)
            session.add(
                ActivityFile(
                    id=str(uuid.uuid4()),
                    activity_id=activity.id,
                    submission_id=submission_id,
                    uploaded_by=uploaded_by,
                    original_name=name,
                    content_type=content_type,
                    size_bytes=size,
                    storage_key=key,
                    created_at=utc_now(),
                )
            )
    except BaseException:
        for key in written:
            file_storage.delete_stored(key)
        raise
    return written


async def add_attachments(
    session: Session, teacher_uid: str, activity_id: str, uploads: list[UploadFile]
) -> ActivityResponse:
    activity = _teacher_activity(session, activity_id, teacher_uid)
    if not uploads:
        raise HTTPException(status_code=422, detail="Choose at least one file.")
    existing = len(_files(session, activity.id, None))
    written = await _store_files(session, activity, None, teacher_uid, uploads, existing)
    try:
        activity.updated_at = utc_now()
        session.add(activity)
        session.commit()
    except BaseException:
        session.rollback()
        for key in written:
            file_storage.delete_stored(key)
        raise
    session.refresh(activity)
    return _activity_response(session, activity)


def delete_attachment(
    session: Session, teacher_uid: str, activity_id: str, file_id: str
) -> ActivityResponse:
    activity = _teacher_activity(session, activity_id, teacher_uid)
    record = session.get(ActivityFile, validate_document_id(file_id, "file ID"))
    if record is None or record.activity_id != activity.id or record.submission_id is not None:
        raise HTTPException(status_code=404, detail="File not found.")
    key = record.storage_key
    session.delete(record)
    session.commit()
    file_storage.delete_stored(key)
    session.refresh(activity)
    return _activity_response(session, activity)


def _class_roster(session: Session, class_id: str) -> list[tuple[str, str]]:
    uids = {
        item.student_uid
        for item in session.exec(
            select(ClassMembership)
            .where(ClassMembership.class_id == class_id)
            .where(ClassMembership.status == "active")
        ).all()
    }
    if not uids:
        return []
    profiles = {user.uid: user for user in session.exec(select(User).where(User.uid.in_(uids))).all()}
    return [
        (uid, ((profiles[uid].name or profiles[uid].display_name) if uid in profiles else None) or uid)
        for uid in uids
    ]


def submission_roster(
    session: Session, teacher_uid: str, activity_id: str
) -> SubmissionRosterResponse:
    """Every student in the activity's sections with their submission state."""
    activity = _teacher_activity(session, activity_id, teacher_uid)
    submissions = {
        item.student_uid: item
        for item in session.exec(
            select(ActivitySubmission).where(ActivitySubmission.activity_id == activity.id)
        ).all()
    }
    rows: list[SubmissionRosterRow] = []
    seen: set[str] = set()
    for class_id in get_sections(session, "activity", activity.id, activity.class_id):
        if not teacher_can_manage_lesson(session, teacher_uid, class_id, activity.subject_id):
            continue
        school_class = session.get(Class, class_id)
        for uid, name in _class_roster(session, class_id):
            if uid in seen:
                continue
            seen.add(uid)
            submission = submissions.get(uid)
            if submission is None:
                state = "missing"
            elif submission.graded_at is not None:
                state = "graded"
            elif _is_late(activity, submission):
                state = "late"
            else:
                state = "submitted"
            rows.append(
                SubmissionRosterRow(
                    student_uid=uid,
                    name=name,
                    class_id=class_id,
                    section=school_class.section if school_class else None,
                    state=state,
                    submission=(
                        _submission_response(session, activity, submission) if submission else None
                    ),
                )
            )
    rows.sort(key=lambda row: (row.name.casefold(), row.student_uid))
    return SubmissionRosterResponse(activity=_activity_response(session, activity), students=rows)


def grade_submission(
    session: Session, teacher_uid: str, activity_id: str, student_uid: str, data: GradeRequest
) -> SubmissionRosterRow:
    activity = _teacher_activity(session, activity_id, teacher_uid)
    if data.score > activity.points:
        raise HTTPException(
            status_code=422, detail=f"The score cannot be more than {activity.points} points."
        )
    submission = session.exec(
        select(ActivitySubmission)
        .where(ActivitySubmission.activity_id == activity.id)
        .where(ActivitySubmission.student_uid == student_uid)
    ).first()
    if submission is None:
        raise HTTPException(status_code=404, detail="This student has not submitted yet.")
    submission.score = data.score
    submission.feedback = (data.feedback or "").strip() or None
    submission.graded_at = utc_now()
    submission.graded_by = teacher_uid
    session.add(submission)
    session.commit()
    session.refresh(submission)
    roster = submission_roster(session, teacher_uid, activity_id)
    return next(row for row in roster.students if row.student_uid == student_uid)


# ---------------------------------------------------------------------------
# Student side
# ---------------------------------------------------------------------------
def student_activity_class(
    session: Session,
    student_uid: str,
    activity: Activity,
    student_class_ids: set[str] | None = None,
) -> str | None:
    """The student's section through which they can see this activity, if any."""
    if activity.status != "published":
        return None
    if require_active_subject(session, activity.subject_id) is None:
        return None
    if student_class_ids is None:
        student_class_ids = student_active_class_ids(session, student_uid)
    candidates = set(get_sections(session, "activity", activity.id, activity.class_id))
    candidates &= student_class_ids
    if activity.module_id is not None:
        candidates &= module_audience_class_ids(session, activity.module_id)
    for class_id in sorted(candidates):
        if has_active_assignment(session, class_id, activity.subject_id):
            return class_id
    return None


def _student_view(
    session: Session, activity: Activity, student_uid: str
) -> StudentActivityResponse:
    submission = session.exec(
        select(ActivitySubmission)
        .where(ActivitySubmission.activity_id == activity.id)
        .where(ActivitySubmission.student_uid == student_uid)
    ).first()
    due = _aware(activity.due_at)
    past_due = due is not None and utc_now() > due
    window_open = not past_due or activity.allow_late_submissions
    if submission is not None and submission.graded_at is not None:
        state = "graded"
    elif submission is not None:
        state = "late" if _is_late(activity, submission) else "submitted"
    elif past_due:
        state = "missing" if activity.allow_late_submissions else "closed"
    else:
        state = "open"
    can_submit = window_open and (submission is None or submission.graded_at is None)
    return StudentActivityResponse(
        id=activity.id,
        title=activity.title,
        instructions=activity.instructions,
        subject_id=activity.subject_id,
        module_id=activity.module_id,
        due_at=due,
        points=activity.points,
        allow_late_submissions=activity.allow_late_submissions,
        attachments=[_file_response(item) for item in _files(session, activity.id, None)],
        state=state,
        can_submit=can_submit,
        submission=_submission_response(session, activity, submission) if submission else None,
    )


def list_student_activities(session: Session, student_uid: str) -> list[StudentActivityResponse]:
    class_ids = student_active_class_ids(session, student_uid)
    candidate_ids = owners_in_sections(session, "activity", class_ids)
    if not candidate_ids:
        return []
    activities = session.exec(
        select(Activity).where(Activity.id.in_(candidate_ids)).where(Activity.status == "published")
    ).all()
    visible = [
        item for item in activities if student_activity_class(session, student_uid, item, class_ids)
    ]
    far_future = datetime.max.replace(tzinfo=timezone.utc)
    visible.sort(key=lambda item: (_aware(item.due_at) or far_future, item.title))
    return [_student_view(session, item, student_uid) for item in visible]


def _student_activity(session: Session, student_uid: str, activity_id: str) -> tuple[Activity, str]:
    validate_document_id(activity_id, "activity ID")
    activity = session.get(Activity, activity_id)
    class_id = (
        student_activity_class(session, student_uid, activity) if activity is not None else None
    )
    if activity is None or class_id is None:
        raise HTTPException(status_code=404, detail="Activity not found.")
    return activity, class_id


def get_student_activity(
    session: Session, student_uid: str, activity_id: str
) -> StudentActivityResponse:
    activity, _ = _student_activity(session, student_uid, activity_id)
    return _student_view(session, activity, student_uid)


def _require_can_submit(activity: Activity, submission: ActivitySubmission | None) -> None:
    if submission is not None and submission.graded_at is not None:
        raise HTTPException(status_code=409, detail="This activity was already graded.")
    due = _aware(activity.due_at)
    if due is not None and utc_now() > due and not activity.allow_late_submissions:
        raise HTTPException(status_code=409, detail="This activity is past its due date.")


async def submit_activity(
    session: Session,
    student_uid: str,
    activity_id: str,
    text_response: str | None,
    uploads: list[UploadFile],
) -> StudentActivityResponse:
    """Create or update the student's submission, adding any new files."""
    activity, class_id = _student_activity(session, student_uid, activity_id)
    submission = session.exec(
        select(ActivitySubmission)
        .where(ActivitySubmission.activity_id == activity.id)
        .where(ActivitySubmission.student_uid == student_uid)
    ).first()
    _require_can_submit(activity, submission)

    text = (text_response or "").strip() or None
    if text is not None and len(text) > MAX_TEXT_RESPONSE:
        raise HTTPException(status_code=422, detail="Your answer is too long.")
    existing_files = len(_files(session, activity.id, submission.id)) if submission else 0
    if text is None and not uploads and existing_files == 0:
        raise HTTPException(status_code=422, detail="Write an answer or attach at least one file.")

    now = utc_now()
    if submission is None:
        submission = ActivitySubmission(
            id=str(uuid.uuid4()),
            activity_id=activity.id,
            student_uid=student_uid,
            class_id=class_id,
            submitted_at=now,
            updated_at=now,
        )
    submission.text_response = text
    submission.submitted_at = now
    submission.updated_at = now
    session.add(submission)
    session.flush()
    written = await _store_files(session, activity, submission.id, student_uid, uploads, existing_files)
    try:
        session.commit()
    except BaseException:
        session.rollback()
        for key in written:
            file_storage.delete_stored(key)
        raise
    return _student_view(session, activity, student_uid)


def delete_submission_file(
    session: Session, student_uid: str, activity_id: str, file_id: str
) -> StudentActivityResponse:
    activity, _ = _student_activity(session, student_uid, activity_id)
    submission = session.exec(
        select(ActivitySubmission)
        .where(ActivitySubmission.activity_id == activity.id)
        .where(ActivitySubmission.student_uid == student_uid)
    ).first()
    record = session.get(ActivityFile, validate_document_id(file_id, "file ID"))
    if submission is None or record is None or record.submission_id != submission.id:
        raise HTTPException(status_code=404, detail="File not found.")
    _require_can_submit(activity, submission)
    key = record.storage_key
    session.delete(record)
    session.commit()
    file_storage.delete_stored(key)
    return _student_view(session, activity, student_uid)


# ---------------------------------------------------------------------------
# Downloads
# ---------------------------------------------------------------------------
def authorize_download(
    session: Session, uid: str, role: str, file_id: str
) -> ActivityFile:
    """Teachers: files of their activities. Students: attachments of
    activities they can see, and files of their own submission."""
    record = session.get(ActivityFile, validate_document_id(file_id, "file ID"))
    activity = session.get(Activity, record.activity_id) if record else None
    if record is None or activity is None:
        raise HTTPException(status_code=404, detail="File not found.")
    if role == "teacher":
        _teacher_activity(session, activity.id, uid)
        return record
    if role == "student" and student_activity_class(session, uid, activity):
        if record.submission_id is None:
            return record
        submission = session.get(ActivitySubmission, record.submission_id)
        if submission is not None and submission.student_uid == uid:
            return record
    raise HTTPException(status_code=404, detail="File not found.")
