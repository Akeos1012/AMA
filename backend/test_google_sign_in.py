"""Google sign-in is limited to the school's email domain (#22)."""

import os
import unittest
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, SQLModel, create_engine

from app.api import auth as auth_api
from app.db.models import User
from app.db.session import get_session

NOW = datetime.now(timezone.utc)


def google_token(email, verified=True, uid="g-uid", role=None):
    token = {
        "uid": uid,
        "email": email,
        "email_verified": verified,
        "firebase": {"sign_in_provider": "google.com"},
    }
    if role:
        token["role"] = role
    return token


class GoogleSignInTest(unittest.TestCase):
    def setUp(self) -> None:
        self.engine = create_engine(
            "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
        )
        SQLModel.metadata.create_all(self.engine)
        with Session(self.engine) as session:
            session.add(User(uid="teacher-1", role="teacher", created_at=NOW))
            session.commit()

        app = FastAPI()
        app.include_router(auth_api.router, prefix="/api")

        def override_session():
            with Session(self.engine) as session:
                yield session

        app.dependency_overrides[get_session] = override_session
        self.client = TestClient(app)
        self.token = {}
        self.patches = [
            patch.dict(os.environ, {"ALLOWED_GOOGLE_DOMAINS": "ama.edu.ph"}),
            patch("app.api.auth.firebase_admin.get_app"),
            patch(
                "app.api.auth.firebase_auth.verify_id_token",
                side_effect=lambda *args, **kwargs: dict(self.token),
            ),
        ]
        for item in self.patches:
            item.start()

    def tearDown(self) -> None:
        for item in reversed(self.patches):
            item.stop()

    def me(self):
        return self.client.get("/api/auth/me", headers={"Authorization": "Bearer x"})

    def test_school_domain_is_allowed(self) -> None:
        self.token = google_token("Teacher@AMA.edu.ph", uid="teacher-1", role="teacher")
        response = self.me()
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"uid": "teacher-1", "role": "teacher"})

    def test_other_domains_and_unverified_emails_are_rejected(self) -> None:
        for token in (
            google_token("someone@gmail.com", role="teacher"),
            google_token("x@ama.edu.ph.evil.com", role="teacher"),
            google_token("teacher@ama.edu.ph", verified=False, role="teacher"),
        ):
            self.token = token
            response = self.me()
            self.assertEqual(response.status_code, 403, token["email"])
            self.assertIn("school email", response.json()["detail"])

    def test_google_sign_in_is_off_without_a_configured_domain(self) -> None:
        self.token = google_token("teacher@ama.edu.ph", role="teacher")
        with patch.dict(os.environ, {"ALLOWED_GOOGLE_DOMAINS": ""}):
            self.assertEqual(self.me().status_code, 403)

    def test_password_sign_in_is_unaffected(self) -> None:
        self.token = {
            "uid": "teacher-1",
            "role": "teacher",
            "email": "teacher@gmail.com",
            "firebase": {"sign_in_provider": "password"},
        }
        self.assertEqual(self.me().status_code, 200)

    def discard(self):
        return self.client.post(
            "/api/auth/google/unregistered", headers={"Authorization": "Bearer x"}
        )

    def test_unregistered_google_account_is_deleted(self) -> None:
        self.token = google_token("new@ama.edu.ph", uid="orphan")
        account = SimpleNamespace(
            custom_claims=None, provider_data=[SimpleNamespace(provider_id="google.com")]
        )
        with patch("app.api.auth.firebase_auth.get_user", return_value=account), patch(
            "app.api.auth.firebase_auth.delete_user"
        ) as delete_user:
            response = self.discard()
        self.assertEqual(response.json(), {"deleted": True})
        delete_user.assert_called_once_with("orphan")

    def test_registered_or_linked_accounts_are_never_deleted(self) -> None:
        cases = [
            # Has an LMS profile.
            (google_token("t@ama.edu.ph", uid="teacher-1"), None),
            # Has a role claim.
            (google_token("t@ama.edu.ph", uid="x", role="student"), None),
            # Also has a password login (admin-created account linked to Google).
            (
                google_token("t@ama.edu.ph", uid="linked"),
                SimpleNamespace(
                    custom_claims=None,
                    provider_data=[
                        SimpleNamespace(provider_id="google.com"),
                        SimpleNamespace(provider_id="password"),
                    ],
                ),
            ),
        ]
        for token, account in cases:
            self.token = token
            with patch(
                "app.api.auth.firebase_auth.get_user", return_value=account
            ), patch("app.api.auth.firebase_auth.delete_user") as delete_user:
                response = self.discard()
            self.assertEqual(response.json(), {"deleted": False}, token["uid"])
            delete_user.assert_not_called()


if __name__ == "__main__":
    unittest.main()
