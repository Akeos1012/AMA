import asyncio
import logging
from contextlib import asynccontextmanager

import firebase_admin
from firebase_admin import credentials, firestore
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pathlib import Path
from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent
load_dotenv(BASE_DIR / ".env")

from app.api.auth import router as auth_router
from app.api.admin_users import router as admin_users_router
from app.api.admin_subjects import router as admin_subjects_router
from app.api.admin_classes import router as admin_classes_router
from app.api.admin_classes import teacher_router as teacher_classes_router
from app.api.lessons import router as lessons_router
from app.api.teacher_portal import router as teacher_portal_router
from app.api.activities import router as activities_router
from app.api.quizzes import router as quizzes_router
from app.api.realtime_websocket import router as realtime_websocket_router
from app.services.student_quiz_service import run_expiry_sweep
from app.services.realtime_quiz_service import run_realtime_expiry_sweep

cred = credentials.Certificate(BASE_DIR / "firebase-service-account.json")

if not firebase_admin._apps:
    firebase_admin.initialize_app(cred)


logger = logging.getLogger("app.main")
logger.setLevel(logging.INFO)


def _configure_worker_logger() -> logging.Logger:
    logger.setLevel(logging.INFO)
    non_fallback_handlers = [
        handler
        for handler in logger.handlers
        if not getattr(handler, "_ama_worker_fallback_handler", False)
    ]
    if non_fallback_handlers:
        return logger

    uvicorn_handlers = logging.getLogger("uvicorn").handlers
    if uvicorn_handlers:
        logger.handlers = []
        for handler in uvicorn_handlers:
            if handler not in logger.handlers:
                logger.addHandler(handler)
        logger.propagate = False
    elif not logger.handlers and not logging.getLogger().handlers:
        fallback_handler = logging.StreamHandler()
        fallback_handler.setLevel(logging.INFO)
        fallback_handler.setFormatter(
            logging.Formatter("%(levelname)s: %(name)s - %(message)s")
        )
        fallback_handler._ama_worker_fallback_handler = True
        logger.addHandler(fallback_handler)
        logger.propagate = False
    return logger


@asynccontextmanager
async def lifespan(app: FastAPI):
    _configure_worker_logger()

    async def finalize_expired_quizzes():
        logger.info("Quiz expiry worker started (interval=15s).")

        def _run_sweep() -> int:
            from sqlmodel import Session
            from app.db.session import get_engine

            with Session(get_engine()) as session:
                return run_expiry_sweep(session)

        while True:
            try:
                finalized = await asyncio.to_thread(_run_sweep)
                if finalized:
                    logger.info("Quiz expiry sweep completed: finalized=%d", finalized)
                else:
                    logger.debug("Quiz expiry sweep completed: finalized=0")
            except Exception:
                logger.exception("Quiz expiry sweep failed.")
            await asyncio.sleep(15)

    async def advance_realtime_quizzes():
        logger.info("Realtime quiz progression worker started (interval=1s).")

        def _run_realtime_sweep() -> int:
            from sqlmodel import Session
            from app.db.session import get_engine

            with Session(get_engine()) as session:
                return run_realtime_expiry_sweep(session)

        while True:
            next_run = asyncio.get_running_loop().time() + 1
            try:
                advanced = await asyncio.to_thread(_run_realtime_sweep)
                if advanced:
                    logger.info(
                        "Realtime quiz progression sweep completed: advanced=%d",
                        advanced,
                    )
                else:
                    logger.debug("Realtime quiz progression sweep completed: advanced=0")
            except Exception:
                logger.exception("Realtime quiz progression sweep failed.")
            await asyncio.sleep(
                max(0, next_run - asyncio.get_running_loop().time())
            )

    workers = [
        asyncio.create_task(finalize_expired_quizzes()),
        asyncio.create_task(advance_realtime_quizzes()),
    ]
    try:
        yield
    finally:
        for worker in workers:
            worker.cancel()
        await asyncio.gather(*workers, return_exceptions=True)


app = FastAPI(title="AMA LMS API", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://127.0.0.1:5173",
        "http://localhost:5173",
        "http://127.0.0.1:5500",
        "http://localhost:5500",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(auth_router, prefix="/api")
app.include_router(admin_users_router, prefix="/api")
app.include_router(admin_subjects_router, prefix="/api")
app.include_router(admin_classes_router, prefix="/api")
app.include_router(teacher_classes_router, prefix="/api")
app.include_router(lessons_router, prefix="/api")
app.include_router(quizzes_router, prefix="/api")
app.include_router(realtime_websocket_router, prefix="/api")
app.include_router(teacher_portal_router, prefix="/api")
app.include_router(activities_router, prefix="/api")
