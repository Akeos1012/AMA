import logging

from typing import Any

from fastapi import (
    APIRouter,
    Depends,
    File,
    Form,
    HTTPException,
    Request,
    Response,
    UploadFile,
    status,
)
from sqlmodel import Session

from app.api.auth import verify_firebase_token
from app.db.session import get_session
from app.ai.gemini_client import GeminiClient
from app.models.generation import (
    GenerateQuizRequestBody,
    QuizDraft,
    QuizDraftCreateRequest,
    QuizDraftUpdateRequest,
    PublishQuizRequest,
    QuestionRegenerateRequest,
    QuestionRegenerateResponse,
)
from app.models.lesson import (
    LessonCreateRequest,
    LessonImportPreview,
    LessonResponse,
    LessonUpdateRequest,
)
from app.models.module import (
    ModuleCreateRequest,
    ModuleResponse,
    ModuleUpdateRequest,
)
from app.services import module_service
from app.services.quiz_generation_orchestrator import (
    QuizGenerationOrchestrator,
)
from app.services.lesson_access_service import (
    has_active_assignment,
    require_active_class,
    require_active_subject,
    require_teacher_lesson_access,
    student_can_read_lesson,
    teacher_can_manage_lesson,
    validate_active_account,
)
from app.services.lesson_service import (
    aware_datetime,
    create_lesson as create_lesson_service,
    delete_lesson as delete_lesson_service,
    get_lesson as get_lesson_service,
    lesson_response,
    lesson_snapshot,
    list_lessons as list_lessons_service,
    set_publication_status as set_publication_status_service,
    update_lesson as update_lesson_service,
)
from app.services.lesson_import_service import (
    authorize_lesson_import as authorize_lesson_import_service,
    import_lesson_pdf as import_lesson_pdf_service,
    import_lesson_txt as import_lesson_txt_service,
    lesson_import_preview as lesson_import_preview_service,
    read_import_file as read_import_file_service,
)
from app.services.quiz_generation_service import (
    QuizGenerationService,
)
from app.services.lesson_quiz_service import (
    create_quiz_draft as create_quiz_draft_service,
    delete_quiz_draft as delete_quiz_draft_service,
    generate_quiz_for_lesson as generate_quiz_for_lesson_service,
    list_quiz_drafts as list_quiz_drafts_service,
    list_published_quizzes as list_published_quizzes_service,
    publish_quiz as publish_quiz_service,
    regenerate_quiz_question as regenerate_quiz_question_service,
    unpublish_quiz as unpublish_quiz_service,
    quiz_draft_response,
    update_quiz_draft as update_quiz_draft_service,
)
from app.validation.quiz_validator import QuizValidator
from app.validation.lesson_validation import (
    validate_document_id,
    validate_publishable_lesson,
)

router = APIRouter()

logger = logging.getLogger(__name__)
LESSON_COLLECTION = "lessons"
USER_COLLECTION = "users"
CLASS_COLLECTION = "classes"
SUBJECT_COLLECTION = "subjects"
ASSIGNMENT_COLLECTION = "class_teacher_assignments"
MEMBERSHIP_COLLECTION = "class_memberships"
QUIZ_COLLECTION = "quizzes"


def require_role(decoded_token: dict[str, Any], role: str) -> str:
    if decoded_token.get("role") != role:
        raise HTTPException(status_code=403, detail="Insufficient permissions.")
    uid = decoded_token.get("uid")
    if not isinstance(uid, str) or not uid:
        raise HTTPException(status_code=401, detail="Invalid Firebase ID token.")
    return uid


@router.post(
    "/lessons",
    response_model=LessonResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_lesson(
    data: LessonCreateRequest,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> LessonResponse:
    teacher_uid = require_role(decoded_token, "teacher")
    validate_document_id(data.class_id, "class ID")
    validate_document_id(data.subject_id, "subject ID")
    validate_active_account(session, teacher_uid, "teacher")

    return create_lesson_service(session, data, teacher_uid)


def authorize_lesson_import(
    decoded_token: dict[str, Any],
    class_id: str,
    subject_id: str,
    session: Session,
):
    teacher_uid = require_role(decoded_token, "teacher")
    validate_document_id(class_id, "class ID")
    validate_document_id(subject_id, "subject ID")
    validate_active_account(session, teacher_uid, "teacher")
    return authorize_lesson_import_service(
        session,
        teacher_uid,
        class_id,
        subject_id,
    )


async def read_import_file(
    file: UploadFile,
    expected_extension: str,
    max_bytes: int,
) -> bytes:
    return await read_import_file_service(file, expected_extension, max_bytes)


def lesson_import_preview(
    source_type: str,
    text: str,
    page_count: int | None = None,
) -> LessonImportPreview:
    return lesson_import_preview_service(source_type, text, page_count)


@router.post(
    "/lessons/import/txt",
    response_model=LessonImportPreview,
)
async def import_lesson_txt(
    file: UploadFile = File(...),
    class_id: str = Form(...),
    subject_id: str = Form(...),
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> LessonImportPreview:
    authorize_lesson_import(decoded_token, class_id, subject_id, session)
    return await import_lesson_txt_service(file)


@router.post(
    "/lessons/import/pdf",
    response_model=LessonImportPreview,
)
async def import_lesson_pdf(
    file: UploadFile = File(...),
    class_id: str = Form(...),
    subject_id: str = Form(...),
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> LessonImportPreview:
    authorize_lesson_import(decoded_token, class_id, subject_id, session)
    return await import_lesson_pdf_service(file)


@router.get("/lessons", response_model=list[LessonResponse])
def list_lessons(
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> list[LessonResponse]:
    role = decoded_token.get("role")

    if role == "teacher":
        teacher_uid = require_role(decoded_token, "teacher")
        validate_active_account(session, teacher_uid, "teacher")
        return list_lessons_service(session, "teacher", teacher_uid)

    student_uid = require_role(decoded_token, "student")
    validate_active_account(session, student_uid, "student")
    return list_lessons_service(session, "student", student_uid)


@router.get("/lessons/{lesson_id}", response_model=LessonResponse)
def get_lesson(
    lesson_id: str,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> LessonResponse:
    _, data = lesson_snapshot(session, lesson_id)

    if decoded_token.get("role") == "teacher":
        teacher_uid = require_role(decoded_token, "teacher")
        validate_active_account(session, teacher_uid, "teacher")
        return get_lesson_service(
            session,
            lesson_id,
            data,
            "teacher",
            teacher_uid,
        )

    student_uid = require_role(decoded_token, "student")
    validate_active_account(session, student_uid, "student")
    return get_lesson_service(
        session,
        lesson_id,
        data,
        "student",
        student_uid,
    )


@router.patch("/lessons/{lesson_id}", response_model=LessonResponse)
def update_lesson(
    lesson_id: str,
    data: LessonUpdateRequest,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> LessonResponse:
    teacher_uid = require_role(decoded_token, "teacher")
    validate_active_account(session, teacher_uid, "teacher")
    return update_lesson_service(session, lesson_id, data, teacher_uid)


def set_publication_status(
    lesson_id: str,
    decoded_token: dict[str, Any],
    published: bool,
    session: Session,
) -> LessonResponse:
    teacher_uid = require_role(decoded_token, "teacher")
    validate_active_account(session, teacher_uid, "teacher")
    return set_publication_status_service(
        session,
        lesson_id,
        teacher_uid,
        published,
    )


@router.post("/lessons/{lesson_id}/publish", response_model=LessonResponse)
def publish_lesson(
    lesson_id: str,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> LessonResponse:
    return set_publication_status(lesson_id, decoded_token, True, session)


@router.post("/lessons/{lesson_id}/unpublish", response_model=LessonResponse)
def unpublish_lesson(
    lesson_id: str,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> LessonResponse:
    return set_publication_status(lesson_id, decoded_token, False, session)


@router.delete("/lessons/{lesson_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_lesson(
    lesson_id: str,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> Response:
    teacher_uid = require_role(decoded_token, "teacher")
    validate_active_account(session, teacher_uid, "teacher")
    delete_lesson_service(session, lesson_id, teacher_uid)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ---------------------------------------------------------------------------
# Modules: teacher-owned groups of lessons with their own publish state.
# ---------------------------------------------------------------------------
def require_active_teacher(decoded_token: dict[str, Any], session: Session) -> str:
    teacher_uid = require_role(decoded_token, "teacher")
    validate_active_account(session, teacher_uid, "teacher")
    return teacher_uid


@router.post(
    "/modules",
    response_model=ModuleResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_module(
    data: ModuleCreateRequest,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> ModuleResponse:
    teacher_uid = require_active_teacher(decoded_token, session)
    return module_service.create_module(session, data, teacher_uid)


@router.get("/modules", response_model=list[ModuleResponse])
def list_modules(
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> list[ModuleResponse]:
    if decoded_token.get("role") == "teacher":
        teacher_uid = require_active_teacher(decoded_token, session)
        return module_service.list_teacher_modules(session, teacher_uid)

    # Students only get published modules that hold a lesson they can read,
    # so this never reveals modules from other classes.
    student_uid = require_role(decoded_token, "student")
    validate_active_account(session, student_uid, "student")
    visible_lessons = list_lessons_service(session, "student", student_uid)
    module_ids = {
        lesson.module_id for lesson in visible_lessons if lesson.module_id
    }
    return module_service.list_published_modules(session, module_ids)


@router.patch("/modules/{module_id}", response_model=ModuleResponse)
def update_module(
    module_id: str,
    data: ModuleUpdateRequest,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> ModuleResponse:
    teacher_uid = require_active_teacher(decoded_token, session)
    return module_service.update_module(session, module_id, data, teacher_uid)


@router.post("/modules/{module_id}/publish", response_model=ModuleResponse)
def publish_module(
    module_id: str,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> ModuleResponse:
    teacher_uid = require_active_teacher(decoded_token, session)
    return module_service.set_module_publication_status(
        session, module_id, teacher_uid, True
    )


@router.post("/modules/{module_id}/unpublish", response_model=ModuleResponse)
def unpublish_module(
    module_id: str,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> ModuleResponse:
    teacher_uid = require_active_teacher(decoded_token, session)
    return module_service.set_module_publication_status(
        session, module_id, teacher_uid, False
    )


@router.delete("/modules/{module_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_module(
    module_id: str,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> Response:
    teacher_uid = require_active_teacher(decoded_token, session)
    module_service.delete_module(session, module_id, teacher_uid)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


def get_quiz_orchestrator() -> QuizGenerationOrchestrator:
    client = GeminiClient()
    service = QuizGenerationService(llm_client=client)
    validator = QuizValidator()
    return QuizGenerationOrchestrator(generation_service=service, validator=validator)


@router.post(
    "/lessons/{lesson_id}/generate-quiz",
    response_model=QuizDraft,
    status_code=status.HTTP_201_CREATED,
)
def generate_quiz_for_lesson(
    lesson_id: str,
    body: GenerateQuizRequestBody,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    orchestrator: QuizGenerationOrchestrator = Depends(get_quiz_orchestrator),
    session: Session = Depends(get_session),
) -> QuizDraft:
    teacher_uid = require_role(decoded_token, "teacher")
    validate_active_account(session, teacher_uid, "teacher")
    lesson_id = validate_document_id(lesson_id, "lesson ID")

    _, lesson_data = lesson_snapshot(session, lesson_id)
    if lesson_data.get("teacher_id") != teacher_uid:
        raise HTTPException(status_code=404, detail="Lesson not found.")
    require_teacher_lesson_access(session, teacher_uid, lesson_data)
    return generate_quiz_for_lesson_service(
        session=session,
        lesson_id=lesson_id,
        lesson_data=lesson_data,
        teacher_uid=teacher_uid,
        body=body,
        orchestrator=orchestrator,
    )


@router.post(
    "/quizzes/{quiz_id}/questions/{question_index}/regenerate",
    response_model=QuestionRegenerateResponse,
)
def regenerate_quiz_question(
    quiz_id: str,
    question_index: int,
    body: QuestionRegenerateRequest,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    orchestrator: QuizGenerationOrchestrator = Depends(get_quiz_orchestrator),
    session: Session = Depends(get_session),
) -> QuestionRegenerateResponse:
    teacher_uid = require_role(decoded_token, "teacher")
    validate_active_account(session, teacher_uid, "teacher")
    return regenerate_quiz_question_service(
        session=session,
        quiz_id=quiz_id,
        question_index=question_index,
        teacher_uid=teacher_uid,
        body=body,
        orchestrator=orchestrator,
    )


@router.post(
    "/quizzes",
    response_model=QuizDraft,
    status_code=status.HTTP_201_CREATED,
)
def create_quiz_draft(
    body: QuizDraftCreateRequest,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> QuizDraft:
    teacher_uid = require_role(decoded_token, "teacher")
    validate_active_account(session, teacher_uid, "teacher")
    return create_quiz_draft_service(session, body, teacher_uid)


@router.get("/quizzes", response_model=list[QuizDraft])
def list_quiz_drafts(
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> list[QuizDraft]:
    teacher_uid = require_role(decoded_token, "teacher")
    validate_active_account(session, teacher_uid, "teacher")
    return list_quiz_drafts_service(session, teacher_uid)


@router.get("/quizzes/published", response_model=list[QuizDraft])
def list_published_quizzes(
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> list[QuizDraft]:
    teacher_uid = require_role(decoded_token, "teacher")
    validate_active_account(session, teacher_uid, "teacher")
    return list_published_quizzes_service(session, teacher_uid)


@router.patch("/quizzes/{quiz_id}", response_model=QuizDraft)
def update_quiz_draft(
    quiz_id: str,
    body: QuizDraftUpdateRequest,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> QuizDraft:
    teacher_uid = require_role(decoded_token, "teacher")
    validate_active_account(session, teacher_uid, "teacher")
    return update_quiz_draft_service(session, quiz_id, teacher_uid, body)


@router.delete("/quizzes/{quiz_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_quiz_draft(
    quiz_id: str,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> Response:
    teacher_uid = require_role(decoded_token, "teacher")
    validate_active_account(session, teacher_uid, "teacher")
    delete_quiz_draft_service(session, quiz_id, teacher_uid)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/quizzes/{quiz_id}/publish", response_model=QuizDraft)
def publish_quiz(
    quiz_id: str,
    body: PublishQuizRequest,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> QuizDraft:
    teacher_uid = require_role(decoded_token, "teacher")
    validate_active_account(session, teacher_uid, "teacher")
    return publish_quiz_service(session, quiz_id, teacher_uid, body)


@router.post("/quizzes/{quiz_id}/unpublish", response_model=QuizDraft)
def unpublish_quiz(
    quiz_id: str,
    request: Request,
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
    session: Session = Depends(get_session),
) -> QuizDraft:
    teacher_uid = require_role(decoded_token, "teacher")
    validate_active_account(session, teacher_uid, "teacher")
    return unpublish_quiz_service(
        session,
        quiz_id,
        teacher_uid,
        request_id=getattr(request.state, "request_id", None),
    )
