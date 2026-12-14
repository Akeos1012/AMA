"""Realtime quiz WebSocket endpoint.

Split out of app/api/quizzes.py so the live-push/socket-lifecycle logic
lives separately from the ordinary REST endpoints in that file.

Firestore's `on_snapshot` listeners pushed updates to this socket without
polling. Postgres/Neon has no equivalent wired up here (that would mean
LISTEN/NOTIFY plus a trigger on every table this touches), so this polls
the session/participants/responses state on a short interval instead and
only sends a message when something actually changed. 1 second matches the
realtime-quiz background sweep's own cadence, so students/teachers never
wait longer than that sweep already does for a question to advance.
"""

import asyncio
import logging

from fastapi import APIRouter, HTTPException, WebSocket, WebSocketDisconnect
from firebase_admin import auth as firebase_auth

from app.api.auth import _is_google_sign_in, google_sign_in_allowed
from sqlmodel import Session, select

from app.db.models import RealtimeQuizParticipant, RealtimeQuizResponse, RealtimeQuizSession
from app.db.session import get_engine
from app.services.lesson_access_service import validate_active_account
from app.services.realtime_quiz_service import get_realtime_session

router = APIRouter()
logger = logging.getLogger("app.api.realtime_websocket")

POLL_INTERVAL_SECONDS = 1


def _state_fingerprint(session: Session, session_id: str) -> tuple:
    record = session.get(RealtimeQuizSession, session_id)
    if record is None:
        return None
    participant_rows = session.exec(
        select(
            RealtimeQuizParticipant.student_uid,
            RealtimeQuizParticipant.score,
            RealtimeQuizParticipant.correct_count,
        ).where(RealtimeQuizParticipant.session_id == session_id)
    ).all()
    response_count = session.exec(
        select(RealtimeQuizResponse.id).where(RealtimeQuizResponse.session_id == session_id)
    ).all()
    return (
        record.status,
        record.current_question_index,
        record.question_deadline,
        record.updated_at,
        tuple(sorted(participant_rows)),
        len(response_count),
    )


@router.websocket("/realtime/sessions/{session_id}/ws")
async def realtime_session_websocket(websocket: WebSocket, session_id: str):
    await websocket.accept()
    try:
        auth_message = await asyncio.wait_for(websocket.receive_json(), timeout=10)
        token = auth_message.get("token") if isinstance(auth_message, dict) else None
        if not isinstance(token, str) or not token:
            await websocket.close(code=1008, reason="Authentication required.")
            return
        decoded_token = firebase_auth.verify_id_token(
            token, check_revoked=True, clock_skew_seconds=10
        )
        uid = decoded_token.get("uid")
        role = decoded_token.get("role")
        if _is_google_sign_in(decoded_token) and not google_sign_in_allowed(decoded_token):
            await websocket.close(code=1008, reason="Authentication required.")
            return
        if not isinstance(uid, str) or role not in {"teacher", "student"}:
            await websocket.close(code=1008, reason="Authentication required.")
            return

        def fetch_state():
            with Session(get_engine()) as db_session:
                validate_active_account(db_session, uid, role)
                if role == "teacher":
                    state = get_realtime_session(db_session, session_id, teacher_uid=uid)
                else:
                    state = get_realtime_session(db_session, session_id, student_uid=uid)
                fingerprint = _state_fingerprint(db_session, session_id)
                return state, fingerprint

        state, last_fingerprint = await asyncio.to_thread(fetch_state)
        await websocket.send_json({"type": "state", "data": state.model_dump(mode="json")})

        ticks_since_send = 0
        while True:
            await asyncio.sleep(POLL_INTERVAL_SECONDS)
            ticks_since_send += 1
            try:
                state, fingerprint = await asyncio.to_thread(fetch_state)
            except HTTPException:
                await websocket.close(code=1008, reason="Realtime session access denied.")
                return
            if fingerprint == last_fingerprint:
                if ticks_since_send >= 20:
                    await websocket.send_json({"type": "heartbeat"})
                    ticks_since_send = 0
                continue
            last_fingerprint = fingerprint
            ticks_since_send = 0
            await websocket.send_json({"type": "state", "data": state.model_dump(mode="json")})
            if state.status in {"completed", "closed"}:
                await websocket.close(code=4000, reason="Realtime session ended.")
                return
    except WebSocketDisconnect:
        return
    except asyncio.TimeoutError:
        await websocket.close(code=1008, reason="Authentication timed out.")
    except (
        firebase_auth.ExpiredIdTokenError,
        firebase_auth.RevokedIdTokenError,
        firebase_auth.UserDisabledError,
        firebase_auth.InvalidIdTokenError,
        ValueError,
        KeyError,
        HTTPException,
    ):
        await websocket.close(code=1008, reason="Realtime session access denied.")
    except Exception:
        logger.exception("Realtime websocket failed (session_id=%s).", session_id)
        await websocket.close(
            code=1011,
            reason="Realtime connection failed.",
        )
