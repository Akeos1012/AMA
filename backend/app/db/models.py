"""
SQLModel schema mirroring the current Firestore collections.

Design notes:
- Firestore doc IDs become primary keys (`str`) to avoid rewriting every
  caller that passes around a Firebase uid / Firestore-generated ID.
- Firestore's flexible/nested fields (lesson content blocks, quiz question
  payloads, realtime ordering arrays) are kept as JSON columns instead of
  being fully normalized, since they are read/written as whole blobs by the
  application today and normalizing them is a separate, larger decision.
- "Marker"/uniqueness-constraint collections (class_unique_keys,
  class_adviser_claims, quiz_attempt_starts) are replaced by real unique
  constraints on the owning tables instead of being kept as separate tables.
"""

from datetime import date, datetime
from typing import Any

from sqlalchemy import Index, text
from sqlmodel import JSON, Column, Field, SQLModel, UniqueConstraint


# ---------------------------------------------------------------------------
# users
# ---------------------------------------------------------------------------
class User(SQLModel, table=True):
    __tablename__ = "users"

    uid: str = Field(primary_key=True)  # Firebase Auth uid
    role: str  # "admin" | "teacher" | "student"
    status: str = Field(default="active")
    name: str | None = None
    display_name: str | None = None
    email: str | None = None
    grade_level: str | None = None
    section: str | None = None
    sex: str | None = None  # "boy" | "girl", students only
    student_id: str | None = Field(default=None, index=True)
    employee_id: str | None = Field(default=None, index=True)
    department_subject: str | None = None
    created_at: datetime = Field(default_factory=datetime.utcnow)
    updated_at: datetime | None = None


# ---------------------------------------------------------------------------
# subjects
# ---------------------------------------------------------------------------
class Subject(SQLModel, table=True):
    __tablename__ = "subjects"
    __table_args__ = (UniqueConstraint("code", name="uq_subjects_code"),)

    id: str = Field(primary_key=True)
    name: str
    code: str
    description: str | None = None
    status: str = Field(default="active")
    grade_levels: list[str] = Field(default_factory=list, sa_column=Column(JSON))
    teacher_ids: list[str] = Field(default_factory=list, sa_column=Column(JSON))
    created_at: datetime = Field(default_factory=datetime.utcnow)
    updated_at: datetime | None = None


# ---------------------------------------------------------------------------
# classes
# ---------------------------------------------------------------------------
class Class(SQLModel, table=True):
    __tablename__ = "classes"
    __table_args__ = (
        UniqueConstraint(
            "grade_level", "section", "school_year",
            name="uq_classes_grade_section_year",
        ),
    )

    id: str = Field(primary_key=True)
    name: str
    grade_level: str
    section: str
    school_year: str = Field(index=True)
    capacity: int | None = None
    status: str = Field(default="active")
    lead_teacher_uid: str | None = Field(default=None, foreign_key="users.uid")
    schedule: list[dict[str, Any]] = Field(default_factory=list, sa_column=Column(JSON))
    created_at: datetime = Field(default_factory=datetime.utcnow)
    updated_at: datetime | None = None


# One active adviser per (teacher, school_year) is the uniqueness rule
# `class_adviser_claims` enforced in Firestore; expressed here directly
# instead of a side "marker" table.
class ClassAdviserConstraint(SQLModel, table=True):
    __tablename__ = "class_adviser_claims"
    __table_args__ = (
        UniqueConstraint(
            "lead_teacher_uid", "school_year", name="uq_adviser_one_class_per_year"
        ),
    )

    class_id: str = Field(primary_key=True, foreign_key="classes.id")
    lead_teacher_uid: str = Field(foreign_key="users.uid")
    school_year: str


# ---------------------------------------------------------------------------
# class_teacher_assignments
# ---------------------------------------------------------------------------
class ClassTeacherAssignment(SQLModel, table=True):
    __tablename__ = "class_teacher_assignments"
    __table_args__ = (
        UniqueConstraint(
            "class_id", "subject_id", "teacher_uid",
            name="uq_assignment_class_subject_teacher",
        ),
    )

    id: str = Field(primary_key=True)
    class_id: str = Field(foreign_key="classes.id", index=True)
    subject_id: str = Field(foreign_key="subjects.id", index=True)
    teacher_uid: str = Field(foreign_key="users.uid", index=True)
    status: str = Field(default="active")
    created_at: datetime = Field(default_factory=datetime.utcnow)
    updated_at: datetime | None = None


# ---------------------------------------------------------------------------
# class_memberships
# ---------------------------------------------------------------------------
class ClassMembership(SQLModel, table=True):
    __tablename__ = "class_memberships"
    __table_args__ = (
        UniqueConstraint("class_id", "student_uid", name="uq_membership_class_student"),
    )

    id: str = Field(primary_key=True)
    class_id: str = Field(foreign_key="classes.id", index=True)
    student_uid: str = Field(foreign_key="users.uid", index=True)
    status: str = Field(default="active")
    created_at: datetime = Field(default_factory=datetime.utcnow)
    updated_at: datetime | None = None


# ---------------------------------------------------------------------------
# activities (#32): teacher-posted work that students submit text/files for
# ---------------------------------------------------------------------------
class Activity(SQLModel, table=True):
    __tablename__ = "activities"

    id: str = Field(primary_key=True)
    teacher_id: str = Field(foreign_key="users.uid", index=True)
    subject_id: str = Field(foreign_key="subjects.id", index=True)
    class_id: str = Field(foreign_key="classes.id", index=True)  # primary section
    module_id: str | None = Field(default=None, foreign_key="lesson_modules.id", index=True)
    title: str
    instructions: str | None = None
    due_at: datetime | None = Field(default=None, index=True)
    points: int = Field(default=100)
    allow_late_submissions: bool = Field(default=False)
    status: str = Field(default="draft", index=True)  # "draft" | "published"
    published_at: datetime | None = None
    created_at: datetime = Field(default_factory=datetime.utcnow)
    updated_at: datetime | None = None


class ActivitySection(SQLModel, table=True):
    __tablename__ = "activity_sections"

    activity_id: str = Field(foreign_key="activities.id", primary_key=True)
    class_id: str = Field(foreign_key="classes.id", primary_key=True, index=True)


class ActivitySubmission(SQLModel, table=True):
    __tablename__ = "activity_submissions"
    __table_args__ = (
        UniqueConstraint("activity_id", "student_uid", name="uq_submission_activity_student"),
    )

    id: str = Field(primary_key=True)
    activity_id: str = Field(foreign_key="activities.id", index=True)
    student_uid: str = Field(foreign_key="users.uid", index=True)
    class_id: str = Field(foreign_key="classes.id")  # the student's section
    text_response: str | None = None
    submitted_at: datetime
    updated_at: datetime | None = None
    score: float | None = None
    feedback: str | None = None
    graded_at: datetime | None = None
    graded_by: str | None = Field(default=None, foreign_key="users.uid")


class ActivityFile(SQLModel, table=True):
    """A stored upload: a teacher attachment (submission_id is None) or a
    file in a student's submission. The bytes live on disk under
    storage_key; nothing user-supplied is used as a path."""

    __tablename__ = "activity_files"

    id: str = Field(primary_key=True)
    activity_id: str = Field(foreign_key="activities.id", index=True)
    submission_id: str | None = Field(
        default=None, foreign_key="activity_submissions.id", index=True
    )
    uploaded_by: str = Field(foreign_key="users.uid")
    original_name: str
    content_type: str
    size_bytes: int
    storage_key: str = Field(unique=True)
    created_at: datetime = Field(default_factory=datetime.utcnow)


# ---------------------------------------------------------------------------
# Grade Setup: DepEd-style component weights per class + subject, and which
# component (Written Works / Performance Tasks / Quarterly Assessment) each
# quiz or activity counts toward.
# ---------------------------------------------------------------------------
class GradeSetup(SQLModel, table=True):
    __tablename__ = "grade_setups"
    __table_args__ = (
        UniqueConstraint("class_id", "subject_id", name="uq_grade_setup_class_subject"),
    )

    id: str = Field(primary_key=True)
    class_id: str = Field(foreign_key="classes.id", index=True)
    subject_id: str = Field(foreign_key="subjects.id", index=True)
    written_works_weight: int = Field(default=30)
    performance_tasks_weight: int = Field(default=50)
    quarterly_assessment_weight: int = Field(default=20)
    updated_by: str = Field(foreign_key="users.uid")
    updated_at: datetime = Field(default_factory=datetime.utcnow)


class GradeItemComponent(SQLModel, table=True):
    __tablename__ = "grade_item_components"

    item_type: str = Field(primary_key=True)  # "quiz" | "activity"
    item_id: str = Field(primary_key=True)
    component: str  # "ww" | "pt" | "qa"
    updated_at: datetime = Field(default_factory=datetime.utcnow)


# ---------------------------------------------------------------------------
# attendance_records
# ---------------------------------------------------------------------------
# One row per student, per class + subject, per school day, written by the
# teacher who teaches that subject in that class.
class AttendanceRecord(SQLModel, table=True):
    __tablename__ = "attendance_records"
    __table_args__ = (
        UniqueConstraint(
            "class_id", "subject_id", "attendance_date", "student_uid",
            name="uq_attendance_class_subject_date_student",
        ),
    )

    id: str = Field(primary_key=True)
    class_id: str = Field(foreign_key="classes.id", index=True)
    subject_id: str = Field(foreign_key="subjects.id", index=True)
    attendance_date: date = Field(index=True)
    student_uid: str = Field(foreign_key="users.uid", index=True)
    status: str  # "present" | "absent" | "late" | "excused"
    remarks: str | None = None
    recorded_by: str = Field(foreign_key="users.uid")
    created_at: datetime = Field(default_factory=datetime.utcnow)
    updated_at: datetime | None = None


# ---------------------------------------------------------------------------
# lesson_modules
# ---------------------------------------------------------------------------
# A module groups a teacher's lessons for one class + subject. Students only
# see a module's lessons once both the module and the lesson are published.
class LessonModule(SQLModel, table=True):
    __tablename__ = "lesson_modules"

    id: str = Field(primary_key=True)
    teacher_id: str = Field(foreign_key="users.uid", index=True)
    class_id: str = Field(foreign_key="classes.id", index=True)
    subject_id: str = Field(foreign_key="subjects.id", index=True)
    title: str
    description: str | None = None
    position: int = Field(default=0)
    status: str = Field(default="draft")  # "draft" | "published"
    published_at: datetime | None = None
    created_at: datetime = Field(default_factory=datetime.utcnow)
    updated_at: datetime | None = None


# ---------------------------------------------------------------------------
# Sections a module / lesson / quiz is published to.
# The owning row's own class_id (target_class_id for quizzes) stays the
# "primary" section so older code paths keep working; these tables hold the
# full set, which always includes that primary section.
# ---------------------------------------------------------------------------
class ModuleSection(SQLModel, table=True):
    __tablename__ = "module_sections"

    module_id: str = Field(foreign_key="lesson_modules.id", primary_key=True)
    class_id: str = Field(foreign_key="classes.id", primary_key=True, index=True)


class LessonSection(SQLModel, table=True):
    __tablename__ = "lesson_sections"

    lesson_id: str = Field(foreign_key="lessons.id", primary_key=True)
    class_id: str = Field(foreign_key="classes.id", primary_key=True, index=True)


class QuizSection(SQLModel, table=True):
    __tablename__ = "quiz_sections"

    quiz_id: str = Field(foreign_key="quizzes.id", primary_key=True)
    class_id: str = Field(foreign_key="classes.id", primary_key=True, index=True)


# ---------------------------------------------------------------------------
# lessons
# ---------------------------------------------------------------------------
class Lesson(SQLModel, table=True):
    __tablename__ = "lessons"

    id: str = Field(primary_key=True)
    teacher_id: str = Field(foreign_key="users.uid", index=True)
    class_id: str = Field(foreign_key="classes.id", index=True)
    subject_id: str = Field(foreign_key="subjects.id", index=True)
    # Nullable so lessons created before modules existed keep working.
    module_id: str | None = Field(
        default=None, foreign_key="lesson_modules.id", index=True
    )
    title: str
    topic: str | None = None
    learning_objectives: list[str] = Field(
        default_factory=list, sa_column=Column(JSON, nullable=False)
    )
    status: str = Field(default="draft")  # "draft" | "published"
    content: dict[str, Any] = Field(default_factory=dict, sa_column=Column(JSON))
    published_at: datetime | None = None
    created_at: datetime = Field(default_factory=datetime.utcnow)
    updated_at: datetime | None = None


# ---------------------------------------------------------------------------
# quizzes
# ---------------------------------------------------------------------------
class Quiz(SQLModel, table=True):
    __tablename__ = "quizzes"
    __table_args__ = (
        Index(
            "uq_lesson_practice_quiz",
            "lesson_id",
            unique=True,
            postgresql_where=text("assessment_kind = 'lesson_practice'"),
            sqlite_where=text("assessment_kind = 'lesson_practice'"),
        ),
        Index(
            "uq_module_checkpoint_version",
            "source_module_id",
            "formative_version",
            unique=True,
            # Published checkpoints only: drafts all carry version 1 until
            # they are published and numbered.
            postgresql_where=text("assessment_kind = 'module_checkpoint' AND status = 'published'"),
            sqlite_where=text("assessment_kind = 'module_checkpoint' AND status = 'published'"),
        ),
    )

    id: str = Field(primary_key=True)
    lesson_id: str = Field(foreign_key="lessons.id", index=True)
    source_lesson_ids: list[str] = Field(
        default_factory=list,
        sa_column=Column(
            JSON,
            nullable=False,
            # Portable literal: works on Postgres and on the SQLite test DB.
            server_default=text("'[]'"),
        ),
    )
    source_module_id: str | None = None
    class_id: str = Field(foreign_key="classes.id", index=True)
    subject_id: str = Field(foreign_key="subjects.id", index=True)
    teacher_id: str = Field(foreign_key="users.uid", index=True)

    title: str
    assessment_kind: str = Field(default="official", index=True)
    formative_version: int = Field(default=1, ge=1)
    description: str | None = None
    student_instructions: str | None = None
    delivery_mode: str = Field(default="assignment")  # "assignment" | "realtime"
    time_limit_minutes: int | None = None
    passing_score_percentage: int = Field(default=70)
    max_attempts: int = Field(default=1)
    difficulty: str = Field(default="medium")  # "easy" | "medium" | "hard"
    results_released: bool = Field(default=False)
    answer_key_released: bool = Field(default=False)
    question_timer_seconds: int = Field(default=20)
    max_participants: int | None = None
    randomize_questions: bool = Field(default=False)
    randomize_answers: bool = Field(default=False)
    display_leaderboard: bool = Field(default=False)
    show_correct_answers: bool = Field(default=False)
    allow_late_joining: bool = Field(default=False)
    auto_advance: bool = Field(default=False)

    opening_at: datetime | None = Field(default=None, index=True)
    closing_at: datetime | None = Field(default=None, index=True)

    status: str = Field(default="draft", index=True)  # "draft" | "published"
    questions: list[dict[str, Any]] = Field(default_factory=list, sa_column=Column(JSON))
    validation_report: dict[str, Any] | None = Field(default=None, sa_column=Column(JSON))
    model_id: str | None = None

    # Populated only once published.
    published_title: str | None = None
    published_description: str | None = None
    target_class_id: str | None = Field(default=None, foreign_key="classes.id")
    published_grade_level: str | None = None
    published_section: str | None = None
    published_by: str | None = None
    published_at: datetime | None = None

    created_at: datetime = Field(default_factory=datetime.utcnow)
    updated_at: datetime | None = None


# ---------------------------------------------------------------------------
# quiz_attempts / quiz_attempt_drafts
# ---------------------------------------------------------------------------
class QuizAttemptDraft(SQLModel, table=True):
    """
    One row per attempt (not per student): a student can accumulate several
    drafts over time, one per attempt up to the quiz's max_attempts. Only one
    may be "in_progress" at a time per (quiz_id, student_uid), enforced by the
    partial unique index below rather than a blanket unique constraint.
    """

    __tablename__ = "quiz_attempt_drafts"
    __table_args__ = (
        Index(
            "uq_draft_one_in_progress_per_student",
            "quiz_id",
            "student_uid",
            unique=True,
            postgresql_where=text("status = 'in_progress'"),
        ),
    )

    id: str = Field(primary_key=True)
    quiz_id: str = Field(foreign_key="quizzes.id", index=True)
    student_uid: str = Field(foreign_key="users.uid", index=True)
    status: str = Field(default="in_progress")  # "in_progress" | "submitted"
    answers: list[dict[str, Any]] = Field(default_factory=list, sa_column=Column(JSON))
    attempt_number: int = Field(default=1)
    deadline_at: datetime | None = Field(default=None, index=True)
    started_at: datetime = Field(default_factory=datetime.utcnow)


class QuizAttempt(SQLModel, table=True):
    __tablename__ = "quiz_attempts"

    id: str = Field(primary_key=True)
    quiz_id: str = Field(foreign_key="quizzes.id", index=True)
    student_uid: str = Field(foreign_key="users.uid", index=True)
    attempt_number: int = Field(default=1)
    answers: list[dict[str, Any]] = Field(default_factory=list, sa_column=Column(JSON))
    deadline_at: datetime | None = None
    delivery_mode: str = Field(default="assignment")
    session_id: str | None = Field(default=None, foreign_key="realtime_quiz_sessions.id")
    auto_submitted: bool = Field(default=False)
    score: float | None = None
    max_score: float | None = None
    essay_grades: dict[str, list[bool]] = Field(default_factory=dict, sa_column=Column(JSON))
    graded_by: str | None = Field(default=None, foreign_key="users.uid")
    graded_at: datetime | None = None
    submitted_at: datetime = Field(default_factory=datetime.utcnow)


# Replaces quiz_attempt_counters: the next attempt number is derived instead
# of being tracked in its own row (see `next_attempt_number` helper below).


# ---------------------------------------------------------------------------
# Realtime quiz sessions
# ---------------------------------------------------------------------------
class RealtimeQuizLock(SQLModel, table=True):
    """One row per quiz; enforces a single active realtime session per quiz."""

    __tablename__ = "realtime_quiz_locks"

    quiz_id: str = Field(primary_key=True, foreign_key="quizzes.id")
    active_session_id: str | None = Field(default=None, foreign_key="realtime_quiz_sessions.id")


class RealtimeQuizSession(SQLModel, table=True):
    __tablename__ = "realtime_quiz_sessions"

    id: str = Field(primary_key=True)
    quiz_id: str = Field(foreign_key="quizzes.id", index=True)
    teacher_uid: str = Field(foreign_key="users.uid", index=True)
    class_id: str = Field(foreign_key="classes.id", index=True)
    subject_id: str = Field(foreign_key="subjects.id")

    # Denormalized at creation time, same as the current Firestore design.
    grade_level: str | None = None
    section: str | None = None
    title: str | None = None

    room_code: str = Field(index=True, unique=True)
    status: str = Field(default="waiting", index=True)
    # "waiting" | "active" | "paused" | "completed" | "closed"

    question_order: list[int] = Field(default_factory=list, sa_column=Column(JSON))
    answer_orders: dict[str, Any] = Field(default_factory=dict, sa_column=Column(JSON))
    current_question_index: int = Field(default=-1)

    question_timer_seconds: int = Field(default=20)
    max_participants: int | None = None
    allow_late_joining: bool = Field(default=False)
    display_leaderboard: bool = Field(default=False)
    show_correct_answers: bool = Field(default=False)
    auto_advance: bool = Field(default=False)

    question_started_at: datetime | None = None
    question_deadline: datetime | None = Field(default=None, index=True)
    paused_elapsed_ms: int = Field(default=0)
    paused_remaining_seconds: float | None = None
    waiting_expires_at: datetime | None = Field(default=None, index=True)
    participants_count: int = Field(default=0)

    completed_at: datetime | None = None
    closed_at: datetime | None = None
    expiration_reason: str | None = None

    created_at: datetime = Field(default_factory=datetime.utcnow, index=True)
    updated_at: datetime | None = None


class RealtimeQuizParticipant(SQLModel, table=True):
    __tablename__ = "realtime_quiz_participants"
    __table_args__ = (
        UniqueConstraint("session_id", "student_uid", name="uq_participant_session_student"),
    )

    id: str = Field(primary_key=True)
    session_id: str = Field(foreign_key="realtime_quiz_sessions.id", index=True)
    student_uid: str = Field(foreign_key="users.uid", index=True)
    display_name: str | None = None
    score: int = Field(default=0)
    correct_count: int = Field(default=0)
    response_time_ms: int = Field(default=0)
    joined_at: datetime = Field(default_factory=datetime.utcnow)


class RealtimeQuizResponse(SQLModel, table=True):
    __tablename__ = "realtime_quiz_responses"
    __table_args__ = (
        UniqueConstraint(
            "session_id", "student_uid", "question_index",
            name="uq_response_session_student_question",
        ),
    )

    id: str = Field(primary_key=True)
    session_id: str = Field(foreign_key="realtime_quiz_sessions.id", index=True)
    student_uid: str = Field(foreign_key="users.uid", index=True)
    question_index: int
    question_id: int | None = None
    answer: Any = Field(default=None, sa_column=Column(JSON))
    is_correct: bool = Field(default=False)
    score_awarded: int = Field(default=0)
    response_time_ms: int | None = None
    submitted_at: datetime = Field(default_factory=datetime.utcnow)


# Not modeled as a table: `realtime_quiz_room_codes` (Firestore reverse index
# for "join by code"). `RealtimeQuizSession.room_code` now carries a UNIQUE
# index directly, so a lookup is `SELECT ... WHERE room_code = ?` instead of
# a separate collection.
