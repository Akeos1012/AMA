import logging
import uuid
from datetime import datetime, timezone
from typing import Any

from fastapi import HTTPException, status
from pydantic import ValidationError
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, select

from app.ai.client import LLMProviderError
from app.db.models import (
    Class,
    Lesson,
    LessonModule,
    Quiz,
    QuizAttempt,
    QuizAttemptDraft,
    QuizSection,
    RealtimeQuizLock,
)
from app.extraction.lesson_text import (
    ExtractedLessonContent,
    InsufficientLessonContentError,
    combine_extracted_lessons,
    extract_lesson_text,
)
from app.models.generation import (
    GenerateQuizRequestBody,
    GeneratedQuiz,
    QuizDraft,
    QuizDraftCreateRequest,
    QuizDraftUpdateRequest,
    PublishQuizRequest,
    QuestionRegenerateRequest,
    QuestionRegenerateResponse,
    QuizGenerationRequest,
)
from app.services.lesson_service import aware_datetime, lesson_snapshot
from app.services.lesson_access_service import (
    has_active_assignment,
    lesson_audience_class_ids,
    require_active_class,
    require_active_subject,
    require_teacher_lesson_access,
    student_active_class_ids,
    teacher_can_manage_lesson,
)
from app.services import module_service
from app.services.quiz_generation_orchestrator import QuizGenerationOrchestrator
from app.services.section_service import (
    delete_sections,
    get_sections,
    normalize_sections,
    set_sections,
)
from app.services.quiz_generation_service import QuizGenerationServiceError
from app.validation.lesson_validation import validate_document_id
from app.validation.quiz_validator import QuizValidator

# Keep the existing diagnostics logger name so current API tests and operators
# continue to observe the same validation warnings after extraction.
logger = logging.getLogger("app.api.lessons")
MAX_SOURCE_LESSONS = 20
MIN_SOURCE_WORD_COUNT = 15


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _publication_status(data: dict[str, Any], current_time: datetime) -> str:
    opening_at = data.get("opening_at")
    closing_at = data.get("closing_at")
    if not isinstance(opening_at, datetime) or not isinstance(closing_at, datetime):
        return "closed"
    if opening_at >= closing_at:
        return "closed"
    if current_time < opening_at:
        return "scheduled"
    if current_time >= closing_at:
        return "closed"
    return "open"


def _quiz_is_open(data: dict[str, Any], current_time: datetime) -> bool:
    opening_at = data.get("opening_at")
    closing_at = data.get("closing_at")
    if opening_at is not None and closing_at is not None and opening_at >= closing_at:
        return False
    if opening_at is not None and current_time < opening_at:
        return False
    if closing_at is not None and current_time >= closing_at:
        return False
    return True


def quiz_draft_response(quiz_id: str, data: dict[str, Any]) -> QuizDraft:
    response_data = dict(data)
    if not response_data.get("source_lesson_ids"):
        response_data["source_lesson_ids"] = [response_data["lesson_id"]]
    response_data.update(
        {
            "id": quiz_id,
            "created_at": aware_datetime(data.get("created_at"), "created_at"),
            "updated_at": aware_datetime(
                data.get("updated_at") or data.get("created_at"), "updated_at"
            ),
            "published_at": (
                aware_datetime(data["published_at"], "published_at")
                if data.get("published_at") is not None
                else None
            ),
            "opening_at": (
                aware_datetime(data["opening_at"], "opening_at")
                if data.get("opening_at") is not None
                else None
            ),
            "closing_at": (
                aware_datetime(data["closing_at"], "closing_at")
                if data.get("closing_at") is not None
                else None
            ),
        }
    )
    try:
        return QuizDraft.model_validate(response_data)
    except (TypeError, ValidationError) as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Stored quiz draft data is invalid.",
        ) from exc


def _has_active_realtime_session(session: Session, quiz_id: str) -> bool:
    lock = session.get(RealtimeQuizLock, quiz_id)
    return lock is not None and bool(lock.active_session_id)


def _has_student_attempts(session: Session, quiz_id: str) -> bool:
    submitted = session.exec(
        select(QuizAttempt).where(QuizAttempt.quiz_id == quiz_id).limit(1)
    ).first()
    if submitted is not None:
        return True
    in_progress = session.exec(
        select(QuizAttemptDraft).where(QuizAttemptDraft.quiz_id == quiz_id).limit(1)
    ).first()
    return in_progress is not None


def _validate_checkpoint_question_types(
    assessment_kind: str,
    questions: list[Any],
) -> None:
    if assessment_kind == "module_checkpoint" and any(
        (
            question.get("type")
            if isinstance(question, dict)
            else getattr(question, "type", None)
        )
        == "essay"
        for question in questions
    ):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Module checkpoints support objective questions only.",
        )


def _resolve_generation_source_ids(
    session: Session,
    lesson_id: str,
    lesson_data: dict[str, Any],
    teacher_uid: str,
    body: GenerateQuizRequestBody,
) -> tuple[list[str], str | None]:
    if body.source_module_id is not None:
        module = module_service.get_teacher_module(
            session, body.source_module_id, teacher_uid
        )
        class_id = lesson_data.get("class_id")
        module_classes = get_sections(
            session, "module", module.id, module.class_id
        )
        if (
            module.subject_id != lesson_data.get("subject_id")
            or class_id not in module_classes
            or lesson_data.get("module_id") != module.id
        ):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="Choose a module that contains the selected lesson for this class and subject.",
            )

        module_lessons = session.exec(
            select(Lesson)
            .where(Lesson.module_id == module.id)
            .where(Lesson.teacher_id == teacher_uid)
            .where(Lesson.subject_id == module.subject_id)
            .order_by(Lesson.created_at, Lesson.id)
        ).all()
        source_lesson_ids = [
            record.id
            for record in module_lessons
            if class_id
            in get_sections(session, "lesson", record.id, record.class_id)
        ]
        if lesson_id not in source_lesson_ids:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="The selected lesson is not available in this module for the selected class.",
            )
        if len(source_lesson_ids) > MAX_SOURCE_LESSONS:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=f"A module can include at most {MAX_SOURCE_LESSONS} lessons for one quiz generation.",
            )
        return source_lesson_ids, module.id

    source_lesson_ids = body.source_lesson_ids or [lesson_id]
    if lesson_id not in source_lesson_ids:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="The selected lesson must be included among the quiz sources.",
        )
    if len(source_lesson_ids) > MAX_SOURCE_LESSONS:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Select at most {MAX_SOURCE_LESSONS} source lessons.",
        )
    return source_lesson_ids, None


def _extract_quiz_source_text(
    session: Session,
    lesson_id: str,
    lesson_data: dict[str, Any],
    teacher_uid: str,
    source_lesson_ids: list[str],
) -> ExtractedLessonContent:
    if (
        not source_lesson_ids
        or len(source_lesson_ids) > MAX_SOURCE_LESSONS
        or len(set(source_lesson_ids)) != len(source_lesson_ids)
        or lesson_id not in source_lesson_ids
    ):
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Stored quiz source data is invalid.",
        )

    primary_class_id = lesson_data.get("class_id")
    subject_id = lesson_data.get("subject_id")
    if not teacher_can_manage_lesson(
        session, teacher_uid, primary_class_id or "", subject_id or ""
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You are not authorized to generate this quiz.",
        )

    ordered_ids = [lesson_id, *(item for item in source_lesson_ids if item != lesson_id)]
    extracted_sources = []
    for source_id in ordered_ids:
        if source_id == lesson_id:
            source_data = lesson_data
        else:
            _, source_data = lesson_snapshot(session, source_id)
        if source_data.get("teacher_id") != teacher_uid:
            raise HTTPException(status_code=404, detail="Source lesson not found.")
        if source_data.get("subject_id") != subject_id:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="All source lessons must use the selected lesson's subject.",
            )
        source_classes = get_sections(
            session,
            "lesson",
            source_id,
            source_data.get("class_id"),
        )
        if primary_class_id not in source_classes:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="All source lessons must be assigned to the selected lesson's class.",
            )
        try:
            extracted_sources.append(
                extract_lesson_text(
                    source_data,
                    min_word_count=0,
                    lesson_id=source_id,
                )
            )
        except InsufficientLessonContentError as exc:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=exc.message,
            ) from exc

    combined = combine_extracted_lessons(extracted_sources)
    if not combined.passages or combined.word_count < MIN_SOURCE_WORD_COUNT:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=(
                f"Selected lesson content has {combined.word_count} substantive word(s), "
                f"which is below the minimum threshold of {MIN_SOURCE_WORD_COUNT} words."
            ),
        )
    return combined


def _run_generation(
    orchestrator: QuizGenerationOrchestrator,
    extracted_lesson: ExtractedLessonContent,
    gen_request: QuizGenerationRequest,
    lesson_id: str,
):
    """Call the AI and require a fully validated result, or raise a clear
    HTTP error. Shared by whole-quiz generation and single-question
    regeneration."""
    try:
        result = orchestrator.orchestrate_generation(
            lesson=extracted_lesson,
            request=gen_request,
        )
    except LLMProviderError:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="AI generation service is currently unavailable. Please try again later.",
        ) from None
    except QuizGenerationServiceError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=exc.message,
        ) from None

    if (
        not result.success
        or not result.quiz
        or not result.validation_report
        or not result.validation_report.is_valid
        or result.validation_report.status != "passed"
    ):
        if result.validation_report is not None:
            logger.warning(
                "Quiz generation failed validation: lesson_id=%s attempts=%s "
                "status=%s grounding_passed=%s correctness_passed=%s",
                lesson_id,
                result.attempts,
                result.validation_report.status,
                result.validation_report.grounding_passed,
                result.validation_report.correctness_passed,
            )
        else:
            logger.warning(
                "Quiz generation failed without a validation report: lesson_id=%s "
                "attempts=%s error=%s",
                lesson_id,
                result.attempts,
                result.error_message,
            )
        failure_detail = result.error_message or "Quiz generation failed validation requirements."
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=failure_detail,
        )
    return result


MAX_AVOID_PROMPTS_CHARS = 4000


def regenerate_quiz_question(
    session: Session,
    quiz_id: str,
    question_index: int,
    teacher_uid: str,
    body: QuestionRegenerateRequest,
    orchestrator: QuizGenerationOrchestrator,
) -> QuestionRegenerateResponse:
    """Generate one replacement question from the draft's saved sources.

    Nothing is saved: the teacher sees the replacement in the editor and
    saves the draft, which revalidates every question again."""
    quiz_id = validate_document_id(quiz_id, "quiz ID")
    record = session.get(Quiz, quiz_id)
    if record is None or record.teacher_id != teacher_uid:
        raise HTTPException(status_code=404, detail="Quiz draft not found.")
    if record.status != "draft":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Only quiz drafts can be changed. Unpublish the quiz first.",
        )
    if question_index < 0 or question_index >= 50:
        raise HTTPException(status_code=422, detail="Choose a valid question.")
    if _has_active_realtime_session(session, quiz_id):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="A quiz with an active realtime session cannot be changed.",
        )
    if record.delivery_mode == "realtime" and body.question_type == "essay":
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Realtime quizzes cannot include essay questions.",
        )

    _, lesson_data = lesson_snapshot(session, record.lesson_id)
    if lesson_data.get("teacher_id") != teacher_uid:
        raise HTTPException(status_code=404, detail="Quiz draft not found.")
    require_teacher_lesson_access(session, teacher_uid, lesson_data)
    extracted_lesson = _extract_quiz_source_text(
        session,
        record.lesson_id,
        lesson_data,
        teacher_uid,
        record.source_lesson_ids or [record.lesson_id],
    )

    instruction_parts = []
    if body.instructions and body.instructions.strip():
        instruction_parts.append(body.instructions.strip())
    avoid = [prompt.strip() for prompt in body.existing_prompts if prompt and prompt.strip()]
    if avoid:
        listed = ""
        for prompt in avoid:
            line = f"- {prompt[:300]}\n"
            if len(listed) + len(line) > MAX_AVOID_PROMPTS_CHARS:
                break
            listed += line
        instruction_parts.append(
            "Write a NEW question that is clearly different from these existing "
            "questions in the same quiz (do not repeat or paraphrase them):\n" + listed
        )
    gen_request = QuizGenerationRequest(
        lesson_id=record.lesson_id,
        question_counts={body.question_type: 1},
        instructions="\n\n".join(instruction_parts) or None,
        difficulty=record.difficulty or "medium",
    )
    result = _run_generation(orchestrator, extracted_lesson, gen_request, record.lesson_id)
    question = result.quiz.questions[0]
    if question.type != body.question_type:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="The AI returned a different question type. Please try again.",
        )
    return QuestionRegenerateResponse(question=question, question_index=question_index)


def create_lesson_practice_quiz(
    session: Session,
    lesson_id: str,
    student_uid: str,
    orchestrator: QuizGenerationOrchestrator,
) -> Quiz:
    lesson_id = validate_document_id(lesson_id, "lesson ID")
    lesson_record = session.exec(
        select(Lesson).where(Lesson.id == lesson_id).with_for_update()
    ).first()
    if lesson_record is None:
        raise HTTPException(status_code=404, detail="Lesson not found.")

    audience_class_ids = lesson_audience_class_ids(
        session, {"id": lesson_id, "class_id": lesson_record.class_id, "module_id": lesson_record.module_id}
    )
    active_class_ids = student_active_class_ids(session, student_uid)
    eligible_class_ids = audience_class_ids.intersection(active_class_ids)
    if (
        lesson_record.status != "published"
        or not any(
            has_active_assignment(session, class_id, lesson_record.subject_id)
            for class_id in eligible_class_ids
        )
    ):
        raise HTTPException(status_code=404, detail="Lesson not found.")

    existing = session.exec(
        select(Quiz)
        .where(Quiz.assessment_kind == "lesson_practice")
        .where(Quiz.lesson_id == lesson_id)
    ).first()
    if existing is not None:
        return existing

    _, lesson_data = lesson_snapshot(session, lesson_id)
    extracted_lesson = _extract_quiz_source_text(
        session,
        lesson_id,
        lesson_data,
        lesson_record.teacher_id,
        [lesson_id],
    )
    request = QuizGenerationRequest(
        lesson_id=lesson_id,
        question_counts={
            "multiple_choice": 3,
            "true_false": 1,
            "identification": 1,
        },
        difficulty="medium",
        instructions=(
            "Create a short formative practice set. Use only multiple-choice, "
            "true/false, and identification questions. Do not include essay questions."
        ),
    )
    result = _run_generation(orchestrator, extracted_lesson, request, lesson_id)
    now = utc_now()
    class_data = session.get(Class, lesson_record.class_id)
    record = Quiz(
        id=str(uuid.uuid4()),
        lesson_id=lesson_id,
        source_lesson_ids=[lesson_id],
        source_module_id=lesson_record.module_id,
        class_id=lesson_record.class_id,
        subject_id=lesson_record.subject_id,
        teacher_id=lesson_record.teacher_id,
        title=f"Test Your Skills: {lesson_record.title}",
        assessment_kind="lesson_practice",
        formative_version=1,
        description="A formative practice quiz based on this lesson.",
        student_instructions="Practice at your own pace. You may try again after reviewing your feedback.",
        delivery_mode="assignment",
        time_limit_minutes=None,
        max_attempts=1,
        difficulty="medium",
        results_released=True,
        answer_key_released=True,
        status="published",
        questions=[question.model_dump(mode="json") for question in result.quiz.questions],
        validation_report=result.validation_report.model_dump(mode="json"),
        model_id=None,
        published_title=f"Test Your Skills: {lesson_record.title}",
        published_description="A formative practice quiz based on this lesson.",
        target_class_id=lesson_record.class_id,
        published_grade_level=getattr(class_data, "grade_level", None),
        published_section=getattr(class_data, "section", None),
        published_by=lesson_record.teacher_id,
        published_at=now,
        created_at=now,
        updated_at=now,
    )
    session.add(record)
    for class_id in audience_class_ids:
        session.add(QuizSection(quiz_id=record.id, class_id=class_id))
    try:
        session.commit()
    except IntegrityError:
        session.rollback()
        existing = session.exec(
            select(Quiz)
            .where(Quiz.assessment_kind == "lesson_practice")
            .where(Quiz.lesson_id == lesson_id)
        ).first()
        if existing is not None:
            return existing
        raise
    session.refresh(record)
    return record


def generate_quiz_for_lesson(
    session: Session,
    lesson_id: str,
    lesson_data: dict[str, Any],
    teacher_uid: str,
    body: GenerateQuizRequestBody,
    orchestrator: QuizGenerationOrchestrator,
) -> QuizDraft:
    draft_record: Quiz | None = None
    if body.draft_id:
        draft_id = validate_document_id(body.draft_id, "quiz ID")
        draft_record = session.get(Quiz, draft_id)
        if draft_record is None:
            raise HTTPException(status_code=404, detail="Quiz draft not found.")
        if (
            draft_record.teacher_id != teacher_uid
            or draft_record.status != "draft"
            or draft_record.lesson_id != lesson_id
            or draft_record.class_id != lesson_data.get("class_id")
            or draft_record.subject_id != lesson_data.get("subject_id")
        ):
            raise HTTPException(status_code=404, detail="Quiz draft not found.")
        if _has_active_realtime_session(session, draft_id):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="A quiz with an active realtime session cannot be regenerated.",
            )
        if (
            draft_record.delivery_mode == "realtime"
            and body.question_counts.get("essay", 0) > 0
        ):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="Realtime quizzes cannot include essay questions.",
            )
        if (
            draft_record.assessment_kind == "module_checkpoint"
            and body.question_counts.get("essay", 0) > 0
        ):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="Module checkpoints support objective questions only.",
            )

    source_lesson_ids, source_module_id = _resolve_generation_source_ids(
        session,
        lesson_id,
        lesson_data,
        teacher_uid,
        body,
    )
    extracted_lesson = _extract_quiz_source_text(
        session,
        lesson_id,
        lesson_data,
        teacher_uid,
        source_lesson_ids,
    )

    gen_request = QuizGenerationRequest(
        lesson_id=lesson_id,
        question_counts=body.question_counts,
        instructions=body.instructions,
        difficulty=body.difficulty,
    )

    if body.max_attempts is not None:
        orchestrator.max_attempts = body.max_attempts

    result = _run_generation(orchestrator, extracted_lesson, gen_request, lesson_id)

    now = utc_now()
    questions_payload = [question.model_dump() for question in result.quiz.questions]
    validation_payload = result.validation_report.model_dump()
    model_id = result.model or "gemini"

    if draft_record is None:
        draft_record = Quiz(
            id=str(uuid.uuid4()),
            lesson_id=lesson_id,
            source_lesson_ids=source_lesson_ids,
            source_module_id=source_module_id,
            class_id=lesson_data.get("class_id"),
            subject_id=lesson_data.get("subject_id"),
            teacher_id=teacher_uid,
            title=result.quiz.title,
            delivery_mode="assignment",
            passing_score_percentage=70,
            max_attempts=1,
            difficulty=body.difficulty,
            question_timer_seconds=20,
            status="draft",
            questions=questions_payload,
            validation_report=validation_payload,
            model_id=model_id,
            created_at=now,
            updated_at=now,
        )
        session.add(draft_record)
    else:
        draft_record.questions = questions_payload
        draft_record.source_lesson_ids = source_lesson_ids
        draft_record.source_module_id = source_module_id
        draft_record.validation_report = validation_payload
        draft_record.model_id = model_id
        draft_record.difficulty = body.difficulty
        draft_record.updated_at = now
        session.add(draft_record)

    session.commit()
    session.refresh(draft_record)
    return quiz_draft_response(draft_record.id, draft_record.model_dump())


def create_quiz_draft(
    session: Session,
    request: QuizDraftCreateRequest,
    teacher_uid: str,
) -> QuizDraft:
    lesson_id = validate_document_id(request.lesson_id, "lesson ID")
    _, lesson_data = lesson_snapshot(session, lesson_id)
    if lesson_data.get("teacher_id") != teacher_uid:
        raise HTTPException(status_code=404, detail="Lesson not found.")
    require_teacher_lesson_access(session, teacher_uid, lesson_data)

    now = utc_now()
    record = Quiz(
        id=str(uuid.uuid4()),
        lesson_id=lesson_id,
        source_lesson_ids=[lesson_id],
        source_module_id=None,
        class_id=lesson_data.get("class_id"),
        subject_id=lesson_data.get("subject_id"),
        teacher_id=teacher_uid,
        title=request.title,
        assessment_kind=request.assessment_kind,
        formative_version=1,
        description=request.description,
        student_instructions=request.student_instructions,
        delivery_mode=request.delivery_mode,
        time_limit_minutes=request.time_limit_minutes,
        passing_score_percentage=request.passing_score_percentage,
        max_attempts=request.max_attempts,
        question_timer_seconds=request.question_timer_seconds,
        max_participants=request.max_participants,
        randomize_questions=request.randomize_questions,
        randomize_answers=request.randomize_answers,
        display_leaderboard=request.display_leaderboard,
        show_correct_answers=request.show_correct_answers,
        allow_late_joining=request.allow_late_joining,
        auto_advance=request.auto_advance,
        difficulty="medium",
        status="draft",
        questions=[],
        created_at=now,
        updated_at=now,
    )
    session.add(record)
    session.commit()
    session.refresh(record)
    return quiz_draft_response(record.id, record.model_dump())


def list_quiz_drafts(session: Session, teacher_uid: str) -> list[QuizDraft]:
    records = session.exec(
        select(Quiz)
        .where(Quiz.teacher_id == teacher_uid)
        .where(Quiz.status == "draft")
    ).all()
    return [quiz_draft_response(record.id, record.model_dump()) for record in records]


def list_published_quizzes(session: Session, teacher_uid: str) -> list[QuizDraft]:
    records = session.exec(
        select(Quiz)
        .where(Quiz.teacher_id == teacher_uid)
        .where(Quiz.status == "published")
    ).all()
    current_time = utc_now()
    return [
        quiz_draft_response(
            record.id,
            record.model_dump()
            | {
                "availability_status": _publication_status(
                    record.model_dump(), current_time
                ),
                "target_class_ids": get_sections(
                    session, "quiz", record.id, record.target_class_id
                ),
            },
        )
        for record in records
    ]


def update_quiz_draft(
    session: Session,
    quiz_id: str,
    teacher_uid: str,
    update: QuizDraftUpdateRequest,
) -> QuizDraft:
    """Update an owned draft and revalidate its complete question set."""
    quiz_id = validate_document_id(quiz_id, "quiz ID")
    record = session.exec(
        select(Quiz).where(Quiz.id == quiz_id).with_for_update()
    ).first()
    if record is None:
        raise HTTPException(status_code=404, detail="Quiz draft not found.")

    current = record.model_dump()
    if current.get("teacher_id") != teacher_uid:
        raise HTTPException(status_code=404, detail="Quiz draft not found.")
    if current.get("status") != "draft":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Only quiz drafts can be modified.",
        )
    if _has_active_realtime_session(session, quiz_id):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="A quiz with an active realtime session cannot be modified.",
        )

    if "title" in update.model_fields_set and update.title is None:
        raise HTTPException(status_code=422, detail="Quiz title cannot be empty.")

    merged = dict(current)
    for field in (
        "title",
        "description",
        "student_instructions",
        "delivery_mode",
        "time_limit_minutes",
        "passing_score_percentage",
        "max_attempts",
        "difficulty",
        "question_timer_seconds",
        "max_participants",
        "randomize_questions",
        "randomize_answers",
        "display_leaderboard",
        "show_correct_answers",
        "allow_late_joining",
        "auto_advance",
        "opening_at",
        "closing_at",
        "questions",
    ):
        if field in update.model_fields_set:
            merged[field] = getattr(update, field)

    opening_at = merged.get("opening_at")
    closing_at = merged.get("closing_at")
    if merged.get("delivery_mode", "assignment") == "realtime" and any(
        question.get("type") == "essay"
        for question in merged.get("questions", [])
        if isinstance(question, dict)
    ):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Realtime quizzes cannot include essay questions.",
        )
    _validate_checkpoint_question_types(
        current.get("assessment_kind", "official"),
        merged.get("questions") or [],
    )
    if opening_at is not None and closing_at is not None:
        if opening_at >= closing_at:
            raise HTTPException(
                status_code=422,
                detail="Opening time must be earlier than closing time.",
            )

    try:
        _, lesson_data = lesson_snapshot(session, current["lesson_id"])
        if (
            lesson_data.get("teacher_id") != teacher_uid
            or lesson_data.get("class_id") != current.get("class_id")
            or lesson_data.get("subject_id") != current.get("subject_id")
        ):
            raise HTTPException(status_code=404, detail="Quiz draft not found.")
        require_teacher_lesson_access(session, teacher_uid, lesson_data)
    except (KeyError, TypeError, ValidationError) as exc:
        raise HTTPException(
            status_code=422,
            detail="Quiz draft contains invalid question or lesson data.",
        ) from exc

    validation_report = None
    questions_to_save = merged["questions"]
    if merged["questions"]:
        try:
            source_lesson_ids = current.get("source_lesson_ids") or [
                current["lesson_id"]
            ]
            extracted_lesson = _extract_quiz_source_text(
                session,
                current["lesson_id"],
                lesson_data,
                teacher_uid,
                source_lesson_ids,
            )
            quiz = GeneratedQuiz(
                title=merged["title"],
                topic=lesson_data.get("topic", "Quiz"),
                lesson_id=current["lesson_id"],
                questions=merged["questions"],
            )
            questions_to_save = [question.model_dump() for question in quiz.questions]
        except (InsufficientLessonContentError, KeyError, TypeError, ValidationError) as exc:
            raise HTTPException(
                status_code=422,
                detail="Quiz draft contains invalid question or lesson data.",
            ) from exc
        validation_report = QuizValidator().validate_quiz(quiz, extracted_lesson)

    record.title = merged["title"]
    record.description = merged.get("description")
    record.student_instructions = merged.get("student_instructions")
    record.delivery_mode = merged.get("delivery_mode", "assignment")
    record.time_limit_minutes = merged.get("time_limit_minutes")
    record.passing_score_percentage = merged.get("passing_score_percentage", 70)
    record.max_attempts = merged.get("max_attempts", 1)
    record.difficulty = merged.get("difficulty", "medium")
    record.question_timer_seconds = merged.get("question_timer_seconds", 20)
    record.max_participants = merged.get("max_participants")
    record.randomize_questions = merged.get("randomize_questions", False)
    record.randomize_answers = merged.get("randomize_answers", False)
    record.display_leaderboard = merged.get("display_leaderboard", False)
    record.show_correct_answers = merged.get("show_correct_answers", False)
    record.allow_late_joining = merged.get("allow_late_joining", False)
    record.opening_at = opening_at
    record.closing_at = closing_at
    record.questions = questions_to_save
    record.validation_report = (
        validation_report.model_dump() if validation_report is not None else None
    )
    record.updated_at = utc_now()
    session.add(record)
    session.commit()
    session.refresh(record)
    return quiz_draft_response(quiz_id, record.model_dump())


def delete_quiz_draft(session: Session, quiz_id: str, teacher_uid: str) -> None:
    """Delete an owned quiz draft without affecting related records."""
    quiz_id = validate_document_id(quiz_id, "quiz ID")
    record = session.exec(
        select(Quiz).where(Quiz.id == quiz_id).with_for_update()
    ).first()
    if record is None:
        raise HTTPException(status_code=404, detail="Quiz draft not found.")
    if record.teacher_id != teacher_uid:
        raise HTTPException(status_code=404, detail="Quiz draft not found.")
    if record.status != "draft":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Only quiz drafts can be deleted.",
        )
    if _has_active_realtime_session(session, quiz_id):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="A quiz with an active realtime session cannot be deleted.",
        )
    if _has_student_attempts(session, quiz_id):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Quiz drafts with student attempts cannot be deleted.",
        )

    _, lesson_data = lesson_snapshot(session, record.lesson_id)
    if (
        lesson_data.get("teacher_id") != teacher_uid
        or lesson_data.get("class_id") != record.class_id
        or lesson_data.get("subject_id") != record.subject_id
    ):
        raise HTTPException(status_code=404, detail="Quiz draft not found.")
    require_teacher_lesson_access(session, teacher_uid, lesson_data)

    delete_sections(session, "quiz", record.id)
    session.flush()
    session.delete(record)
    session.commit()


def unpublish_quiz(
    session: Session,
    quiz_id: str,
    teacher_uid: str,
    *,
    request_id: str | None = None,
) -> QuizDraft:
    """Return an owned, inactive published quiz to draft without deleting records."""
    quiz_id = validate_document_id(quiz_id, "quiz ID")
    try:
        record = session.exec(
            select(Quiz).where(Quiz.id == quiz_id).with_for_update()
        ).first()
        if record is None:
            raise HTTPException(status_code=404, detail="Quiz not found.")
        if record.teacher_id != teacher_uid:
            raise HTTPException(status_code=404, detail="Quiz not found.")
        if record.status != "published":
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Only published quizzes can be unpublished.",
            )
        if _quiz_is_open(record.model_dump(), utc_now()):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="An open quiz cannot be unpublished.",
            )
        if _has_student_attempts(session, quiz_id):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="A quiz with student attempts cannot be unpublished.",
            )

        record.status = "draft"
        record.updated_at = utc_now()
        session.add(record)
        session.commit()
        session.refresh(record)
        return quiz_draft_response(quiz_id, record.model_dump())
    except HTTPException:
        raise
    except Exception as exc:
        session.rollback()
        logger.exception(
            "Quiz unpublish failed (request_id=%s, quiz_id=%s).",
            request_id or "unknown",
            quiz_id,
        )
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to unpublish quiz.",
        ) from exc


def publish_quiz(
    session: Session,
    quiz_id: str,
    teacher_uid: str,
    request: PublishQuizRequest,
) -> QuizDraft:
    """Publish an owned draft to an authorized class with a future schedule."""
    quiz_id = validate_document_id(quiz_id, "quiz ID")
    target_class_ids = normalize_sections(
        request.target_class_id, request.target_class_ids
    )
    target_class_id = target_class_ids[0]
    record = session.exec(
        select(Quiz).where(Quiz.id == quiz_id).with_for_update()
    ).first()
    if record is None:
        raise HTTPException(status_code=404, detail="Quiz draft not found.")

    current = record.model_dump()
    if current.get("teacher_id") != teacher_uid:
        raise HTTPException(status_code=404, detail="Quiz draft not found.")
    if current.get("status") != "draft":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Only quiz drafts can be published.",
        )
    if current.get("delivery_mode", "assignment") != "assignment":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Realtime quizzes are hosted as live sessions, not published as assignments.",
        )
    if not current.get("questions"):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Add at least one question before publishing.",
        )
    _validate_checkpoint_question_types(
        current.get("assessment_kind", "official"),
        current["questions"],
    )

    if request.opening_at <= utc_now():
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Opening time must be in the future.",
        )

    try:
        _, lesson_data = lesson_snapshot(session, current["lesson_id"])
        if (
            lesson_data.get("teacher_id") != teacher_uid
            or lesson_data.get("class_id") != current.get("class_id")
            or lesson_data.get("subject_id") != current.get("subject_id")
        ):
            raise HTTPException(status_code=404, detail="Quiz draft not found.")
        require_teacher_lesson_access(session, teacher_uid, lesson_data)
        target_subject = require_active_subject(session, current["subject_id"])
        target_classes = {}
        for class_id in target_class_ids:
            target_class = require_active_class(session, class_id)
            if (
                target_class is None
                or target_subject is None
                or not teacher_can_manage_lesson(
                    session,
                    teacher_uid,
                    class_id,
                    current["subject_id"],
                )
            ):
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="You are not authorized to publish to one of the selected sections.",
                )
            if not isinstance(target_class.get("grade_level"), str) or not isinstance(
                target_class.get("section"), str
            ):
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail="A selected section has invalid grade or section data.",
                )
            grade_levels = target_subject.get("grade_levels", [])
            if (
                not isinstance(grade_levels, (list, tuple))
                or target_class.get("grade_level") not in grade_levels
            ):
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail="The subject is not available for a selected section's grade level.",
                )
            target_classes[class_id] = target_class
        target_class = target_classes[target_class_id]
        if current.get("assessment_kind") == "module_checkpoint":
            module_id = current.get("source_module_id")
            if not isinstance(module_id, str) or not module_id:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail="A module checkpoint must use a module as its source.",
                )
            module = module_service.get_teacher_module(
                session, module_id, teacher_uid
            )
            session.exec(
                select(LessonModule)
                .where(LessonModule.id == module_id)
                .with_for_update()
            ).first()
            module_class_ids = set(module_service.module_sections(session, module))
            if (
                module.status != "published"
                or module.subject_id != current["subject_id"]
                or not set(target_class_ids).issubset(module_class_ids)
            ):
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail="The checkpoint must target classes in its published module.",
                )
        source_lesson_ids = current.get("source_lesson_ids") or [
            current["lesson_id"]
        ]
        if current.get("assessment_kind") == "module_checkpoint":
            source_records = session.exec(
                select(Lesson).where(Lesson.id.in_(source_lesson_ids))
            ).all()
            if len(source_records) != len(source_lesson_ids) or any(
                source.module_id != current.get("source_module_id")
                for source in source_records
            ):
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail="Every checkpoint source must belong to its selected module.",
                )
        extracted_lesson = _extract_quiz_source_text(
            session,
            current["lesson_id"],
            lesson_data,
            teacher_uid,
            source_lesson_ids,
        )
        quiz = GeneratedQuiz(
            title=current["title"],
            topic=lesson_data.get("topic", "Quiz"),
            lesson_id=current["lesson_id"],
            questions=current["questions"],
        )
    except (InsufficientLessonContentError, KeyError, TypeError, ValidationError) as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Quiz draft contains invalid question or lesson data.",
        ) from exc

    validation_report = QuizValidator().validate_quiz(quiz, extracted_lesson)
    if not validation_report.is_valid or validation_report.status != "passed":
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Quiz draft failed grounding or correctness validation.",
        )

    now = utc_now()
    if record.assessment_kind == "module_checkpoint":
        # Number from every checkpoint of the module, published or not, so a
        # version number is never reused after an unpublish. Done before the
        # status change (and without autoflush) so this row is not flushed
        # as a published version-1 duplicate mid-query.
        with session.no_autoflush:
            prior_versions = session.exec(
                select(Quiz.formative_version)
                .where(Quiz.assessment_kind == "module_checkpoint")
                .where(Quiz.source_module_id == record.source_module_id)
                .where(Quiz.id != record.id)
            ).all()
        record.formative_version = max(prior_versions or [0]) + 1
    record.status = "published"
    if record.assessment_kind == "module_checkpoint":
        record.max_attempts = 1
        record.results_released = True
        record.answer_key_released = True
    record.published_title = request.title
    record.published_description = request.description
    record.target_class_id = target_class_id
    record.published_grade_level = target_class["grade_level"]
    record.published_section = target_class["section"]
    record.opening_at = request.opening_at
    record.closing_at = request.closing_at
    record.published_by = teacher_uid
    record.published_at = now
    record.updated_at = now
    session.add(record)
    set_sections(session, "quiz", record.id, target_class_ids)
    session.commit()
    session.refresh(record)
    return quiz_draft_response(
        quiz_id, record.model_dump() | {"target_class_ids": target_class_ids}
    )
