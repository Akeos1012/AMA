import json
import logging
import re
from datetime import datetime, timezone
from typing import Any, Callable
from uuid import uuid4

import os

import firebase_admin
from firebase_admin import auth as firebase_auth
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlmodel import Session

from app.db.models import User
from app.db.session import get_session

router = APIRouter()
bearer_scheme = HTTPBearer(auto_error=False, scheme_name="BearerAuth")
logger = logging.getLogger(__name__)
REQUEST_ID_PATTERN = re.compile(r"[A-Za-z0-9._:-]{1,128}\Z")
AUTHORIZATION_SCHEME_PATTERN = re.compile(
    r"[A-Za-z][A-Za-z0-9!#$%&'*+.^_`|~-]*\Z"
)

logger.setLevel(logging.INFO)
if not any(
    getattr(handler, "_ama_auth_diagnostic_handler", False)
    for handler in logger.handlers
):
    diagnostic_handler = logging.StreamHandler()
    diagnostic_handler.setLevel(logging.INFO)
    diagnostic_handler.setFormatter(logging.Formatter("%(message)s"))
    diagnostic_handler._ama_auth_diagnostic_handler = True
    logger.addHandler(diagnostic_handler)
logger.propagate = False


def _request_context(request: Request | None) -> dict[str, str]:
    supplied_id = request.headers.get("x-request-id") if request else None
    if supplied_id and REQUEST_ID_PATTERN.fullmatch(supplied_id):
        request_id = supplied_id
        request_id_source = "client"
    else:
        request_id = str(uuid4())
        request_id_source = "server"

    if request is not None:
        request.state.request_id = request_id

    return {
        "request_id": request_id,
        "request_id_source": request_id_source,
        "endpoint": request.url.path if request else "unknown",
        "method": request.method if request else "unknown",
    }


def _log_auth_event(
    context: dict[str, str],
    event: str,
    header_diagnostics: dict[str, Any] | None = None,
) -> None:
    if context["endpoint"] == "unknown":
        return

    record = {
        "event": event,
        "timestamp": datetime.now(timezone.utc).isoformat(),
        **context,
        **(header_diagnostics or {}),
    }
    logger.info(
        "firebase_auth_diagnostic %s",
        json.dumps(record, separators=(",", ":"), sort_keys=True),
    )


def _authorization_header_diagnostics(
    request: Request | None,
    credentials: HTTPAuthorizationCredentials | None,
) -> dict[str, Any]:
    if request is None:
        return {
            "authorization_header_present": False,
            "authorization_scheme": None,
            "httpbearer_credentials_returned": credentials is not None,
            "authorization_state": "request_unavailable",
        }

    authorization = request.headers.get("authorization")
    header_present = authorization is not None
    scheme = None
    has_parameter = False

    if header_present and authorization:
        raw_scheme, separator, parameter = authorization.partition(" ")
        if raw_scheme:
            scheme = (
                raw_scheme.lower()
                if AUTHORIZATION_SCHEME_PATTERN.fullmatch(raw_scheme)
                else "other"
            )
        has_parameter = bool(separator and parameter.strip())

    if not header_present:
        state = "absent"
    elif not authorization or not scheme:
        state = "malformed_authorization"
    elif scheme != "bearer":
        state = "unsupported_scheme"
    elif not has_parameter:
        state = "incomplete_bearer"
    elif credentials is None:
        state = "bearer_not_parsed"
    else:
        state = "bearer_credentials_returned"

    return {
        "authorization_header_present": header_present,
        "authorization_scheme": scheme,
        "httpbearer_credentials_returned": credentials is not None,
        "authorization_state": state,
    }


def allowed_google_domains() -> set[str]:
    """Email domains allowed to sign in with Google, from ALLOWED_GOOGLE_DOMAINS
    (comma-separated, e.g. "ama.edu.ph"). Empty means Google sign-in is off."""
    raw = os.getenv("ALLOWED_GOOGLE_DOMAINS", "")
    return {
        domain.strip().lower().lstrip("@")
        for domain in raw.split(",")
        if domain.strip()
    }


def _is_google_sign_in(decoded_token: dict[str, Any]) -> bool:
    firebase_claims = decoded_token.get("firebase")
    return (
        isinstance(firebase_claims, dict)
        and firebase_claims.get("sign_in_provider") == "google.com"
    )


def google_sign_in_allowed(decoded_token: dict[str, Any]) -> bool:
    email = decoded_token.get("email")
    if not isinstance(email, str) or "@" not in email:
        return False
    if decoded_token.get("email_verified") is not True:
        return False
    return email.rsplit("@", 1)[1].lower() in allowed_google_domains()


def verify_firebase_token(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
    request: Request = None,
) -> dict[str, Any]:
    decoded_token = _decode_firebase_token(credentials, request)
    # Google sign-in is only for verified emails of the school's domain.
    if _is_google_sign_in(decoded_token) and not google_sign_in_allowed(decoded_token):
        _log_auth_event(
            _request_context(request),
            "authorization_denied_google_domain",
            {"uid": decoded_token.get("uid")},
        )
        raise HTTPException(
            status_code=403,
            detail="Google sign-in is only available for school email accounts.",
        )
    return decoded_token


def _decode_firebase_token(
    credentials: HTTPAuthorizationCredentials | None,
    request: Request | None,
) -> dict[str, Any]:
    context = _request_context(request)
    header_diagnostics = _authorization_header_diagnostics(request, credentials)
    _log_auth_event(context, "httpbearer_result", header_diagnostics)

    if credentials is None or credentials.scheme.lower() != "bearer":
        _log_auth_event(
            context,
            "verification_failed_missing_bearer",
            header_diagnostics,
        )
        raise HTTPException(
            status_code=401,
            detail="Missing bearer token",
            headers={"WWW-Authenticate": "Bearer"},
        )

    try:
        try:
            app = firebase_admin.get_app()
        except ValueError:
            try:
                app = firebase_admin.initialize_app()
            except ValueError:
                app = firebase_admin.get_app()
        decoded_token = firebase_auth.verify_id_token(
            credentials.credentials,
            app=app,
            check_revoked=True,
            # Firebase defaults to zero clock-skew tolerance, which makes
            # verification fail intermittently ("Token used too early") on
            # any machine whose clock isn't perfectly synced to the second
            # against the token issuer's. A small leeway absorbs that.
            clock_skew_seconds=10,
        )
    except firebase_auth.ExpiredIdTokenError:
        _log_auth_event(
            context,
            "verification_failed_expired_token",
            header_diagnostics,
        )
        raise HTTPException(
            status_code=401,
            detail="Firebase ID token has expired.",
            headers={"WWW-Authenticate": "Bearer"},
        ) from None
    except firebase_auth.RevokedIdTokenError:
        _log_auth_event(
            context,
            "verification_failed_revoked_token",
            header_diagnostics,
        )
        raise HTTPException(
            status_code=401,
            detail="Firebase ID token has been revoked. Sign in again.",
            headers={"WWW-Authenticate": "Bearer"},
        ) from None
    except firebase_auth.UserDisabledError:
        _log_auth_event(
            context,
            "verification_failed_disabled_user",
            header_diagnostics,
        )
        raise HTTPException(
            status_code=401,
            detail="Firebase user is disabled.",
            headers={"WWW-Authenticate": "Bearer"},
        ) from None
    except firebase_auth.InvalidIdTokenError:
        _log_auth_event(
            context,
            "verification_failed_invalid_token",
            header_diagnostics,
        )
        raise HTTPException(
            status_code=401,
            detail="Invalid Firebase ID token.",
            headers={"WWW-Authenticate": "Bearer"},
        ) from None
    except Exception:
        _log_auth_event(
            context,
            "verification_failed_unexpected",
            header_diagnostics,
        )
        raise

    if not decoded_token.get("uid"):
        _log_auth_event(
            context,
            "verification_failed_invalid_token",
            header_diagnostics,
        )
        raise HTTPException(status_code=401, detail="Invalid Firebase ID token")

    _log_auth_event(context, "verification_succeeded", header_diagnostics)
    return decoded_token


def require_role(required_role: str) -> Callable[..., dict[str, Any]]:
    def verify_role(
        decoded_token: dict[str, Any] = Depends(verify_firebase_token),
        request: Request = None,
    ) -> dict[str, Any]:
        if decoded_token.get("role") != required_role:
            _log_auth_event(
                _request_context(request),
                "authorization_denied_insufficient_role",
            )
            raise HTTPException(status_code=403, detail="Insufficient permissions")
        return decoded_token

    return verify_role

require_admin = require_role("admin")


@router.post("/auth/google/unregistered")
def discard_unregistered_google_account(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
    request: Request = None,
    session: Session = Depends(get_session),
) -> dict[str, bool]:
    """Delete the Firebase user that a Google sign-in just created for an email
    the school never registered. Only touches users that sign in with Google
    alone, carry no role, and have no LMS profile."""
    decoded_token = _decode_firebase_token(credentials, request)
    if not _is_google_sign_in(decoded_token):
        raise HTTPException(status_code=400, detail="Not a Google sign-in.")
    uid = decoded_token["uid"]
    if decoded_token.get("role") or session.get(User, uid) is not None:
        return {"deleted": False}

    account = firebase_auth.get_user(uid)
    providers = {info.provider_id for info in account.provider_data}
    if account.custom_claims or providers != {"google.com"}:
        return {"deleted": False}
    firebase_auth.delete_user(uid)
    _log_auth_event(
        _request_context(request),
        "unregistered_google_account_deleted",
        {"uid": uid},
    )
    return {"deleted": True}


@router.get("/auth/me")
def read_current_user(
    decoded_token: dict[str, Any] = Depends(verify_firebase_token),
) -> dict[str, Any]:
    return {"uid": decoded_token["uid"], "role": decoded_token.get("role")}


@router.get("/auth/admin-test")
def admin_test(
    decoded_token: dict[str, Any] = Depends(require_admin),
) -> dict[str, str]:
    return {"message": "Admin authorization successful"}
