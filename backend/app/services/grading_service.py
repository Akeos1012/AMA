"""Class record, Grade Setup, Grading Sheet and compliance report.

One "class record" (every student × every published official quiz and activity of a
class + subject) feeds three pages:
- Grading Sheet: component percentages, initial grade, transmuted grade.
- Reports (#31): who complied and who did not, per item.
- Grade Setup: weights and which component each item counts toward.

Grading follows the DepEd K-12 scheme: Written Works (WW), Performance Tasks
(PT) and Quarterly Assessment (QA), each a percentage of its highest
possible score, weighted, then transmuted.
"""

import math
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Literal

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlmodel import Session, select

from app.db.models import (
    Activity,
    ActivitySubmission,
    Class,
    ClassMembership,
    GradeItemComponent,
    GradeSetup,
    Quiz,
    Subject,
    User,
)
from app.services import quiz_results_service
from app.services.lesson_access_service import teacher_can_manage_lesson
from app.services.quiz_scoring import question_points
from app.services.section_service import get_sections, owners_in_sections
from app.validation.lesson_validation import validate_document_id

Component = Literal["ww", "pt", "qa"]
COMPONENTS: tuple[Component, ...] = ("ww", "pt", "qa")
COMPONENT_LABELS = {"ww": "Written Works", "pt": "Performance Tasks", "qa": "Quarterly Assessment"}
DEFAULT_WEIGHTS = {"ww": 30, "pt": 50, "qa": 20}
DEFAULT_COMPONENT = {"quiz": "ww", "activity": "pt"}


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _aware(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value


def transmute(initial_grade: float) -> int:
    """DepEd transmutation table: 100 → 100, 60 → 75, 0 → 60."""
    initial_grade = max(0.0, min(100.0, initial_grade))
    if initial_grade >= 60:
        return 75 + math.floor((initial_grade - 60) / 1.6 + 1e-9)
    return 60 + math.floor(initial_grade / 4 + 1e-9)


# ---------------------------------------------------------------------------
# API models
# ---------------------------------------------------------------------------
class GradeWeights(BaseModel):
    model_config = ConfigDict(extra="forbid")

    ww: int = Field(ge=0, le=100)
    pt: int = Field(ge=0, le=100)
    qa: int = Field(ge=0, le=100)

    @model_validator(mode="after")
    def total_is_100(self) -> "GradeWeights":
        if self.ww + self.pt + self.qa != 100:
            raise ValueError("The three weights must add up to 100%.")
        return self


class ItemComponent(BaseModel):
    model_config = ConfigDict(extra="forbid")

    item_type: Literal["quiz", "activity"]
    item_id: str
    component: Component


class GradeSetupSaveRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    class_id: str
    subject_id: str
    weights: GradeWeights
    components: list[ItemComponent] = Field(default_factory=list, max_length=500)


class RecordItem(BaseModel):
    item_type: Literal["quiz", "activity"]
    item_id: str
    title: str
    due_at: datetime | None
    max_points: float
    component: Component
    past_due: bool


CellStatus = Literal["graded", "submitted", "late", "missing", "pending"]


class RecordCell(BaseModel):
    status: CellStatus
    score: float | None = None
    provisional: bool = False


class GradeSetupResponse(BaseModel):
    class_id: str
    subject_id: str
    weights: dict[str, int]
    saved: bool
    items: list[RecordItem]


class SheetStudent(BaseModel):
    student_uid: str
    name: str
    cells: dict[str, RecordCell]
    components: dict[str, float | None]
    initial_grade: float | None
    transmuted_grade: int | None
    ungraded_count: int


class GradingSheetResponse(BaseModel):
    class_id: str
    subject_id: str
    class_label: str
    subject_label: str
    weights: dict[str, int]
    items: list[RecordItem]
    students: list[SheetStudent]


class ComplianceItem(RecordItem):
    complied: int
    not_complied: int
    pending: int


class ComplianceStudent(BaseModel):
    student_uid: str
    name: str
    cells: dict[str, RecordCell]
    complied: int
    missing: int


class ComplianceResponse(BaseModel):
    class_id: str
    subject_id: str
    class_label: str
    subject_label: str
    items: list[ComplianceItem]
    students: list[ComplianceStudent]


# ---------------------------------------------------------------------------
# Class record
# ---------------------------------------------------------------------------
@dataclass
class _Record:
    roster: list[tuple[str, str]]
    items: list[RecordItem]
    cells: dict[str, dict[str, RecordCell]] = field(default_factory=dict)  # uid -> key -> cell


def item_key(item_type: str, item_id: str) -> str:
    return f"{item_type}:{item_id}"


def _require_pair(session: Session, teacher_uid: str, class_id: str, subject_id: str) -> None:
    validate_document_id(class_id, "class ID")
    validate_document_id(subject_id, "subject ID")
    if not teacher_can_manage_lesson(session, teacher_uid, class_id, subject_id):
        raise HTTPException(status_code=403, detail="You do not teach this subject in this class.")


def _roster(session: Session, class_id: str) -> list[tuple[str, str]]:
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
    roster = [
        (uid, ((profiles[uid].name or profiles[uid].display_name) if uid in profiles else None) or uid)
        for uid in uids
    ]
    return sorted(roster, key=lambda item: (item[1].casefold(), item[0]))


def _quiz_max_points(quiz: Quiz) -> float:
    total = 0
    for question in quiz.questions or []:
        if not isinstance(question, dict):
            raise HTTPException(
                status_code=500,
                detail="Stored quiz data is invalid.",
            )
        try:
            total += question_points(question)
        except ValueError:
            raise HTTPException(
                status_code=500,
                detail="Stored quiz data is invalid.",
            ) from None
    return float(total)


def _components(session: Session, keys: list[tuple[str, str]]) -> dict[str, str]:
    if not keys:
        return {}
    ids = [item_id for _, item_id in keys]
    rows = session.exec(select(GradeItemComponent).where(GradeItemComponent.item_id.in_(ids))).all()
    return {item_key(row.item_type, row.item_id): row.component for row in rows}


def _class_record(session: Session, teacher_uid: str, class_id: str, subject_id: str) -> _Record:
    _require_pair(session, teacher_uid, class_id, subject_id)
    now = utc_now()
    roster = _roster(session, class_id)
    roster_uids = {uid for uid, _ in roster}

    activity_ids = owners_in_sections(session, "activity", [class_id])
    activities = [
        item
        for item in session.exec(
            select(Activity)
            .where(Activity.subject_id == subject_id)
            .where(Activity.status == "published")
            .where(Activity.teacher_id == teacher_uid)
        ).all()
        if item.id in activity_ids or item.class_id == class_id
    ]
    quiz_ids = owners_in_sections(session, "quiz", [class_id])
    quizzes = [
        item
        for item in session.exec(
            select(Quiz)
            .where(Quiz.subject_id == subject_id)
            .where(Quiz.status == "published")
            .where(Quiz.teacher_id == teacher_uid)
            .where(Quiz.assessment_kind == "official")
        ).all()
        if item.id in quiz_ids or (not get_sections(session, "quiz", item.id) and item.target_class_id == class_id)
    ]

    saved_components = _components(
        session, [("activity", a.id) for a in activities] + [("quiz", q.id) for q in quizzes]
    )
    items: list[RecordItem] = []
    record = _Record(roster=roster, items=items)
    for uid in roster_uids:
        record.cells[uid] = {}

    for activity in activities:
        key = item_key("activity", activity.id)
        due = _aware(activity.due_at)
        past_due = due is not None and now > due
        items.append(
            RecordItem(
                item_type="activity",
                item_id=activity.id,
                title=activity.title,
                due_at=due,
                max_points=float(activity.points),
                component=saved_components.get(key, DEFAULT_COMPONENT["activity"]),
                past_due=past_due,
            )
        )
        submissions = {
            item.student_uid: item
            for item in session.exec(
                select(ActivitySubmission).where(ActivitySubmission.activity_id == activity.id)
            ).all()
        }
        for uid in roster_uids:
            submission = submissions.get(uid)
            if submission is None:
                cell = RecordCell(status="missing" if past_due else "pending")
            elif submission.graded_at is not None:
                cell = RecordCell(status="graded", score=submission.score)
            else:
                late = due is not None and _aware(submission.submitted_at) > due
                cell = RecordCell(status="late" if late else "submitted")
            record.cells[uid][key] = cell

    for quiz in quizzes:
        key = item_key("quiz", quiz.id)
        closing = _aware(quiz.closing_at)
        past_due = closing is not None and now > closing
        items.append(
            RecordItem(
                item_type="quiz",
                item_id=quiz.id,
                title=quiz.published_title or quiz.title,
                due_at=closing,
                max_points=_quiz_max_points(quiz),
                component=saved_components.get(key, DEFAULT_COMPONENT["quiz"]),
                past_due=past_due,
            )
        )
        try:
            results = quiz_results_service.list_quiz_results(session, quiz.id, teacher_uid)
            by_student = {row.student_uid: row for row in results.students}
        except HTTPException:
            by_student = {}
        for uid in roster_uids:
            row = by_student.get(uid)
            if row is not None and row.submitted and row.score is not None:
                cell = RecordCell(
                    status="graded",
                    score=row.score.earned_points,
                    provisional=not row.score.is_final,
                )
            elif row is not None and row.submitted:
                cell = RecordCell(status="submitted")
            else:
                cell = RecordCell(status="missing" if past_due else "pending")
            record.cells[uid][key] = cell

    items.sort(key=lambda item: (item.due_at or datetime.max.replace(tzinfo=timezone.utc), item.title))
    return record


def _labels(session: Session, class_id: str, subject_id: str) -> tuple[str, str]:
    school_class = session.get(Class, class_id)
    subject = session.get(Subject, subject_id)
    class_label = f"{school_class.grade_level} - {school_class.section}" if school_class else class_id
    return class_label, (subject.name if subject else subject_id)


def _weights(session: Session, class_id: str, subject_id: str) -> tuple[dict[str, int], bool]:
    setup = session.exec(
        select(GradeSetup).where(GradeSetup.class_id == class_id).where(GradeSetup.subject_id == subject_id)
    ).first()
    if setup is None:
        return dict(DEFAULT_WEIGHTS), False
    return {
        "ww": setup.written_works_weight,
        "pt": setup.performance_tasks_weight,
        "qa": setup.quarterly_assessment_weight,
    }, True


# ---------------------------------------------------------------------------
# Grade Setup
# ---------------------------------------------------------------------------
def get_setup(session: Session, teacher_uid: str, class_id: str, subject_id: str) -> GradeSetupResponse:
    record = _class_record(session, teacher_uid, class_id, subject_id)
    weights, saved = _weights(session, class_id, subject_id)
    return GradeSetupResponse(
        class_id=class_id, subject_id=subject_id, weights=weights, saved=saved, items=record.items
    )


def save_setup(session: Session, teacher_uid: str, request: GradeSetupSaveRequest) -> GradeSetupResponse:
    record = _class_record(session, teacher_uid, request.class_id, request.subject_id)
    allowed = {item_key(item.item_type, item.item_id) for item in record.items}
    for entry in request.components:
        if item_key(entry.item_type, entry.item_id) not in allowed:
            raise HTTPException(status_code=422, detail="An item does not belong to this class and subject.")

    now = utc_now()
    setup = session.exec(
        select(GradeSetup)
        .where(GradeSetup.class_id == request.class_id)
        .where(GradeSetup.subject_id == request.subject_id)
    ).first()
    if setup is None:
        setup = GradeSetup(id=str(uuid.uuid4()), class_id=request.class_id, subject_id=request.subject_id, updated_by=teacher_uid, updated_at=now)
    setup.written_works_weight = request.weights.ww
    setup.performance_tasks_weight = request.weights.pt
    setup.quarterly_assessment_weight = request.weights.qa
    setup.updated_by = teacher_uid
    setup.updated_at = now
    session.add(setup)

    for entry in request.components:
        row = session.get(GradeItemComponent, (entry.item_type, entry.item_id))
        if row is None:
            row = GradeItemComponent(item_type=entry.item_type, item_id=entry.item_id, component=entry.component, updated_at=now)
        row.component = entry.component
        row.updated_at = now
        session.add(row)
    session.commit()
    return get_setup(session, teacher_uid, request.class_id, request.subject_id)


# ---------------------------------------------------------------------------
# Grading Sheet
# ---------------------------------------------------------------------------
def grading_sheet(session: Session, teacher_uid: str, class_id: str, subject_id: str) -> GradingSheetResponse:
    """An item counts toward a student's grade once it has a score, or once
    it is past due with nothing submitted (scored 0). Submitted work that is
    not graded yet is left out and counted in ungraded_count."""
    record = _class_record(session, teacher_uid, class_id, subject_id)
    weights, _ = _weights(session, class_id, subject_id)
    class_label, subject_label = _labels(session, class_id, subject_id)
    students = []
    for uid, name in record.roster:
        cells = record.cells.get(uid, {})
        earned = {component: 0.0 for component in COMPONENTS}
        possible = {component: 0.0 for component in COMPONENTS}
        ungraded = 0
        for item in record.items:
            cell = cells.get(item_key(item.item_type, item.item_id))
            if cell is None or item.max_points <= 0:
                continue
            if cell.status == "graded" and cell.score is not None:
                earned[item.component] += cell.score
                possible[item.component] += item.max_points
            elif cell.status == "missing":
                possible[item.component] += item.max_points
            elif cell.status in ("submitted", "late"):
                ungraded += 1
        percentages: dict[str, float | None] = {
            component: (round(earned[component] / possible[component] * 100, 2) if possible[component] else None)
            for component in COMPONENTS
        }
        used_weight = sum(weights[c] for c in COMPONENTS if percentages[c] is not None)
        if used_weight:
            weighted = sum(percentages[c] * weights[c] / 100 for c in COMPONENTS if percentages[c] is not None)
            initial = round(weighted / used_weight * 100, 2)
            transmuted = transmute(initial)
        else:
            initial, transmuted = None, None
        students.append(
            SheetStudent(
                student_uid=uid,
                name=name,
                cells=cells,
                components=percentages,
                initial_grade=initial,
                transmuted_grade=transmuted,
                ungraded_count=ungraded,
            )
        )
    return GradingSheetResponse(
        class_id=class_id,
        subject_id=subject_id,
        class_label=class_label,
        subject_label=subject_label,
        weights=weights,
        items=record.items,
        students=students,
    )


# ---------------------------------------------------------------------------
# Compliance report (#31)
# ---------------------------------------------------------------------------
COMPLIED = {"graded", "submitted", "late"}


def compliance_report(session: Session, teacher_uid: str, class_id: str, subject_id: str) -> ComplianceResponse:
    record = _class_record(session, teacher_uid, class_id, subject_id)
    class_label, subject_label = _labels(session, class_id, subject_id)
    items = []
    for item in record.items:
        key = item_key(item.item_type, item.item_id)
        statuses = [record.cells[uid][key].status for uid, _ in record.roster]
        items.append(
            ComplianceItem(
                **item.model_dump(),
                complied=sum(status in COMPLIED for status in statuses),
                not_complied=sum(status == "missing" for status in statuses),
                pending=sum(status == "pending" for status in statuses),
            )
        )
    students = []
    for uid, name in record.roster:
        cells = record.cells.get(uid, {})
        students.append(
            ComplianceStudent(
                student_uid=uid,
                name=name,
                cells=cells,
                complied=sum(cell.status in COMPLIED for cell in cells.values()),
                missing=sum(cell.status == "missing" for cell in cells.values()),
            )
        )
    return ComplianceResponse(
        class_id=class_id,
        subject_id=subject_id,
        class_label=class_label,
        subject_label=subject_label,
        items=items,
        students=students,
    )


def as_dict(model: BaseModel) -> dict[str, Any]:
    return model.model_dump(mode="json")
