"""One-off copy of Firestore data into the Neon/Postgres schema.

Usage (from backend/):
    .venv/Scripts/python.exe scripts/migrate_firestore_to_neon.py [--dry-run] [--only users,classes]

Safe to re-run: rows whose primary key already exists are skipped (users are
the exception: missing profile fields are filled in from Firestore). Each row
is written in its own savepoint, so a bad record is logged and skipped
without aborting the rest. Every Firestore document read counts against the
daily read quota, so prefer --only when retrying a single collection.
"""

import argparse
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

BACKEND_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND_DIR))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(BACKEND_DIR / ".env")

import firebase_admin  # noqa: E402
from firebase_admin import credentials, firestore  # noqa: E402
from google.api_core.exceptions import ResourceExhausted  # noqa: E402
from sqlalchemy.exc import IntegrityError  # noqa: E402
from sqlmodel import Session, SQLModel  # noqa: E402

from app.db.models import (  # noqa: E402
    Class,
    ClassAdviserConstraint,
    ClassMembership,
    ClassTeacherAssignment,
    Lesson,
    Quiz,
    QuizAttempt,
    QuizAttemptDraft,
    RealtimeQuizLock,
    RealtimeQuizParticipant,
    RealtimeQuizResponse,
    RealtimeQuizSession,
    Subject,
    User,
)
from app.db.session import get_engine  # noqa: E402
from app.services.school_year import current_school_year  # noqa: E402


def now() -> datetime:
    return datetime.now(timezone.utc)


def keep_model_fields(model: type[SQLModel], data: dict[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in data.items() if key in model.model_fields}


def with_timestamps(data: dict[str, Any]) -> dict[str, Any]:
    data.setdefault("created_at", data.get("updated_at") or now())
    return data


# --- per-collection transforms: Firestore dict -> model kwargs -------------

def t_user(doc_id: str, d: dict[str, Any]) -> dict[str, Any]:
    return with_timestamps({**d, "uid": doc_id, "role": d.get("role") or "student"})


def t_subject(doc_id: str, d: dict[str, Any]) -> dict[str, Any]:
    return with_timestamps({
        **d,
        "id": doc_id,
        "name": d.get("name") or d.get("code") or doc_id,
        "code": str(d.get("code") or doc_id).upper(),
        "grade_levels": d.get("grade_levels") or [],
        "teacher_ids": d.get("teacher_ids") or [],
    })


def t_class(doc_id: str, d: dict[str, Any]) -> dict[str, Any]:
    grade, section = d.get("grade_level", ""), d.get("section", "")
    return with_timestamps({
        **d,
        "id": doc_id,
        "name": d.get("name") or f"{grade} - {section}",
        "school_year": d.get("school_year") or current_school_year(),
        "schedule": d.get("schedule") or [],
    })


def t_assignment(doc_id: str, d: dict[str, Any]) -> dict[str, Any]:
    return with_timestamps({**d, "id": doc_id, "teacher_uid": d.get("teacher_uid") or d.get("teacher_id")})


def t_membership(doc_id: str, d: dict[str, Any]) -> dict[str, Any]:
    return with_timestamps({**d, "id": doc_id})


def t_lesson(doc_id: str, d: dict[str, Any]) -> dict[str, Any]:
    return with_timestamps({**d, "id": doc_id, "content": d.get("content") or {}})


def t_quiz(doc_id: str, d: dict[str, Any]) -> dict[str, Any]:
    return with_timestamps({
        **d,
        "id": doc_id,
        "class_id": d.get("class_id") or d.get("target_class_id"),
        "questions": d.get("questions") or [],
        "question_timer_seconds": d.get("question_timer_seconds") or 20,
    })


def t_attempt(doc_id: str, d: dict[str, Any]) -> dict[str, Any]:
    return {
        **d,
        "id": doc_id,
        "answers": d.get("answers") or [],
        "essay_grades": d.get("essay_grades") or {},
        "submitted_at": d.get("submitted_at") or now(),
    }


def t_draft(doc_id: str, d: dict[str, Any]) -> dict[str, Any]:
    return {
        **d,
        "id": doc_id,
        "answers": d.get("answers") or [],
        "started_at": d.get("started_at") or now(),
    }


def t_session(doc_id: str, d: dict[str, Any]) -> dict[str, Any]:
    return with_timestamps({
        **d,
        "id": doc_id,
        "question_order": d.get("question_order") or [],
        "answer_orders": d.get("answer_orders") or {},
        "paused_elapsed_ms": d.get("paused_elapsed_ms") or 0,
    })


def t_participant(doc_id: str, d: dict[str, Any]) -> dict[str, Any]:
    return {**d, "id": doc_id, "display_name": d.get("name") or d.get("display_name"),
            "joined_at": d.get("joined_at") or now()}


def t_response(doc_id: str, d: dict[str, Any]) -> dict[str, Any]:
    return {**d, "id": doc_id, "submitted_at": d.get("submitted_at") or now()}


def t_lock(doc_id: str, d: dict[str, Any]) -> dict[str, Any]:
    return {"quiz_id": d.get("quiz_id") or doc_id, "active_session_id": d.get("active_session_id")}


# Ordered so every foreign key's parent table is filled first.
PLAN: list[tuple[str, type[SQLModel], Callable[[str, dict], dict], str]] = [
    ("users", User, t_user, "uid"),
    ("subjects", Subject, t_subject, "id"),
    ("classes", Class, t_class, "id"),
    ("class_teacher_assignments", ClassTeacherAssignment, t_assignment, "id"),
    ("class_memberships", ClassMembership, t_membership, "id"),
    ("lessons", Lesson, t_lesson, "id"),
    ("quizzes", Quiz, t_quiz, "id"),
    ("realtime_quiz_sessions", RealtimeQuizSession, t_session, "id"),
    ("quiz_attempts", QuizAttempt, t_attempt, "id"),
    ("quiz_attempt_drafts", QuizAttemptDraft, t_draft, "id"),
    ("realtime_quiz_participants", RealtimeQuizParticipant, t_participant, "id"),
    ("realtime_quiz_responses", RealtimeQuizResponse, t_response, "id"),
    ("realtime_quiz_locks", RealtimeQuizLock, t_lock, "quiz_id"),
]


def fill_missing_user_fields(existing: User, incoming: dict[str, Any]) -> bool:
    changed = False
    for key, value in incoming.items():
        if key == "uid" or value in (None, ""):
            continue
        if getattr(existing, key, None) in (None, ""):
            setattr(existing, key, value)
            changed = True
    return changed


def migrate_collection(session, db, name, model, transform, pk, dry_run) -> dict[str, int]:
    stats = {"read": 0, "created": 0, "updated": 0, "skipped": 0, "failed": 0}
    for snapshot in db.collection(name).stream():
        stats["read"] += 1
        try:
            data = keep_model_fields(model, transform(snapshot.id, snapshot.to_dict() or {}))
        except Exception as exc:  # malformed source document
            stats["failed"] += 1
            print(f"  ! {name}/{snapshot.id}: transform failed: {exc}")
            continue

        existing = session.get(model, data[pk])
        if existing is not None:
            if model is User and fill_missing_user_fields(existing, data):
                stats["updated"] += 1
                if not dry_run:
                    session.add(existing)
                    session.commit()
            else:
                stats["skipped"] += 1
            continue

        if dry_run:
            stats["created"] += 1
            continue

        savepoint = session.begin_nested()
        try:
            session.add(model(**data))
            session.flush()
            savepoint.commit()
            session.commit()
            stats["created"] += 1
        except (IntegrityError, ValueError, TypeError) as exc:
            savepoint.rollback()
            session.rollback()
            stats["failed"] += 1
            reason = str(getattr(exc, "orig", exc)).splitlines()[0]
            print(f"  ! {name}/{snapshot.id}: {reason}")
    return stats


def rebuild_adviser_claims(session, dry_run) -> int:
    """Firestore kept adviser uniqueness in a marker collection; derive it from classes instead."""
    created = 0
    for cls in session.query(Class).filter(Class.status == "active", Class.lead_teacher_uid.isnot(None)):
        if session.get(ClassAdviserConstraint, cls.id):
            continue
        if dry_run:
            created += 1
            continue
        savepoint = session.begin_nested()
        try:
            session.add(ClassAdviserConstraint(
                class_id=cls.id, lead_teacher_uid=cls.lead_teacher_uid, school_year=cls.school_year,
            ))
            session.flush()
            savepoint.commit()
            session.commit()
            created += 1
        except IntegrityError:
            savepoint.rollback()
            session.rollback()
            print(f"  ! adviser claim for class {cls.id}: teacher already advises another class this year")
    return created


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--dry-run", action="store_true", help="read Firestore and report, write nothing")
    parser.add_argument("--only", help="comma-separated Firestore collection names to migrate")
    args = parser.parse_args()

    only = {name.strip() for name in args.only.split(",")} if args.only else None
    if not firebase_admin._apps:
        firebase_admin.initialize_app(credentials.Certificate(BACKEND_DIR / "firebase-service-account.json"))
    db = firestore.client()

    with Session(get_engine()) as session:
        for name, model, transform, pk in PLAN:
            if only and name not in only:
                continue
            print(f"- {name}")
            try:
                stats = migrate_collection(session, db, name, model, transform, pk, args.dry_run)
            except ResourceExhausted:
                print(
                    "\nFirestore daily read quota is exhausted (it resets at midnight Pacific "
                    "time). Rows already written are kept; re-run later and they will be skipped."
                )
                sys.exit(1)
            print(f"  {stats}")
        if not only or "classes" in only:
            print(f"- class_adviser_claims (derived): created {rebuild_adviser_claims(session, args.dry_run)}")

    print("Dry run complete, nothing written." if args.dry_run else "Migration complete.")


if __name__ == "__main__":
    main()
