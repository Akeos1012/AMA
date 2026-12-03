import io
import json
import logging
import unittest
from unittest.mock import patch

import firebase_admin
from fastapi import FastAPI, HTTPException
from fastapi.security import HTTPAuthorizationCredentials
from fastapi.testclient import TestClient
from firebase_admin import auth as firebase_auth

from app.api import auth as auth_api
from app.api.auth import verify_firebase_token


class FirebaseTokenVerificationTests(unittest.TestCase):
    def setUp(self):
        self.credentials = HTTPAuthorizationCredentials(
            scheme="Bearer",
            credentials="test-token",
        )

    def assert_rejected(self, error, expected_detail):
        with (
            patch.object(firebase_admin, "get_app", return_value=object()),
            patch.object(firebase_auth, "verify_id_token", side_effect=error),
        ):
            with self.assertRaises(HTTPException) as raised:
                verify_firebase_token(self.credentials)

        self.assertEqual(raised.exception.status_code, 401)
        self.assertEqual(raised.exception.detail, expected_detail)

    def test_expired_token_has_specific_unauthorized_response(self):
        self.assert_rejected(
            firebase_auth.ExpiredIdTokenError("expired", cause=None),
            "Firebase ID token has expired.",
        )

    def test_revoked_token_has_specific_unauthorized_response(self):
        self.assert_rejected(
            firebase_auth.RevokedIdTokenError("revoked"),
            "Firebase ID token has been revoked. Sign in again.",
        )

    def test_disabled_user_has_unauthorized_response(self):
        self.assert_rejected(
            firebase_auth.UserDisabledError("disabled"),
            "Firebase user is disabled.",
        )

    def test_malformed_token_has_generic_unauthorized_response(self):
        self.assert_rejected(
            firebase_auth.InvalidIdTokenError("malformed"),
            "Invalid Firebase ID token.",
        )

    def test_unexpected_verification_errors_are_not_converted_to_unauthorized(self):
        error = RuntimeError("Firebase Admin configuration failed.")
        with (
            patch.object(firebase_admin, "get_app", return_value=object()),
            patch.object(firebase_auth, "verify_id_token", side_effect=error),
        ):
            with self.assertRaises(RuntimeError) as raised:
                verify_firebase_token(self.credentials)

        self.assertIs(raised.exception, error)

    def test_valid_token_is_returned(self):
        decoded = {"uid": "admin-1", "role": "admin"}
        app = object()
        with (
            patch.object(firebase_admin, "get_app", return_value=app),
            patch.object(firebase_auth, "verify_id_token", return_value=decoded) as verify,
        ):
            result = verify_firebase_token(self.credentials)

        verify.assert_called_once_with(
            "test-token",
            app=app,
            check_revoked=True,
        )
        self.assertIs(result, decoded)


class FirebaseAuthASGITests(unittest.TestCase):
    def setUp(self):
        app = FastAPI()
        app.include_router(auth_api.router, prefix="/api")
        self.client = TestClient(app)
        self.log_stream = io.StringIO()
        self.log_handler = logging.StreamHandler(self.log_stream)
        self.logger = auth_api.logger
        self.original_handlers = self.logger.handlers[:]
        self.original_level = self.logger.level
        self.original_propagate = self.logger.propagate
        for handler in self.original_handlers:
            self.logger.removeHandler(handler)
        self.logger.addHandler(self.log_handler)
        self.logger.setLevel(logging.INFO)
        self.logger.propagate = False

    def tearDown(self):
        self.logger.removeHandler(self.log_handler)
        for handler in self.original_handlers:
            self.logger.addHandler(handler)
        self.logger.setLevel(self.original_level)
        self.logger.propagate = self.original_propagate

    def diagnostic_records(self):
        return [
            json.loads(line.split(" ", 1)[1])
            for line in self.log_stream.getvalue().splitlines()
        ]

    def test_valid_bearer_is_parsed_and_request_id_is_logged_safely(self):
        token = "diagnostic-test-token"
        request_id = "client-request-123"
        decoded = {"uid": "user-1", "role": "admin", "sub": "private-subject"}
        app = object()

        with (
            patch.object(firebase_admin, "get_app", return_value=app),
            patch.object(
                firebase_auth,
                "verify_id_token",
                return_value=decoded,
            ) as verify,
        ):
            response = self.client.get(
                "/api/auth/me",
                headers={
                    "Authorization": f"Bearer {token}",
                    "X-Request-ID": request_id,
                },
            )

        self.assertEqual(response.status_code, 200)
        verify.assert_called_once_with(token, app=app, check_revoked=True)
        records = self.diagnostic_records()
        parsed = next(item for item in records if item["event"] == "httpbearer_result")
        self.assertEqual(parsed["request_id"], request_id)
        self.assertEqual(parsed["request_id_source"], "client")
        self.assertEqual(parsed["endpoint"], "/api/auth/me")
        self.assertEqual(parsed["method"], "GET")
        self.assertTrue(parsed["authorization_header_present"])
        self.assertEqual(parsed["authorization_scheme"], "bearer")
        self.assertTrue(parsed["httpbearer_credentials_returned"])
        self.assertEqual(parsed["authorization_state"], "bearer_credentials_returned")
        allowed_fields = {
            "event",
            "timestamp",
            "request_id",
            "request_id_source",
            "endpoint",
            "method",
            "authorization_header_present",
            "authorization_scheme",
            "httpbearer_credentials_returned",
            "authorization_state",
        }
        for record in records:
            self.assertLessEqual(set(record), allowed_fields)
        logs = self.log_stream.getvalue()
        self.assertNotIn(token, logs)
        self.assertNotIn("private-subject", logs)

    def test_auth_logger_has_an_info_level_diagnostic_handler(self):
        self.assertEqual(self.original_level, logging.INFO)
        self.assertTrue(
            any(
                getattr(handler, "_ama_auth_diagnostic_handler", False)
                and handler.level <= logging.INFO
                for handler in self.original_handlers
            )
        )
        self.assertFalse(self.original_propagate)

    def test_missing_authorization_is_distinguished_and_gets_server_request_id(self):
        response = self.client.get("/api/auth/me")

        self.assertEqual(response.status_code, 401)
        parsed = next(
            item
            for item in self.diagnostic_records()
            if item["event"] == "httpbearer_result"
        )
        self.assertEqual(parsed["request_id_source"], "server")
        self.assertTrue(parsed["request_id"])
        self.assertEqual(parsed["authorization_state"], "absent")
        self.assertFalse(parsed["authorization_header_present"])
        self.assertIsNone(parsed["authorization_scheme"])
        self.assertFalse(parsed["httpbearer_credentials_returned"])

    def test_unsupported_scheme_is_distinguished_without_logging_value(self):
        secret = "basic-value-must-not-be-logged"
        response = self.client.get(
            "/api/auth/me",
            headers={
                "Authorization": f"Basic {secret}",
                "X-Request-ID": "unsupported-scheme-123",
            },
        )

        self.assertEqual(response.status_code, 401)
        parsed = next(
            item
            for item in self.diagnostic_records()
            if item["event"] == "httpbearer_result"
        )
        self.assertTrue(parsed["authorization_header_present"])
        self.assertEqual(parsed["authorization_scheme"], "basic")
        self.assertFalse(parsed["httpbearer_credentials_returned"])
        self.assertEqual(parsed["authorization_state"], "unsupported_scheme")
        self.assertNotIn(secret, self.log_stream.getvalue())

    def test_incomplete_bearer_is_distinguished(self):
        response = self.client.get(
            "/api/auth/me",
            headers={
                "Authorization": "Bearer",
                "X-Request-ID": "incomplete-bearer-123",
            },
        )

        self.assertEqual(response.status_code, 401)
        parsed = next(
            item
            for item in self.diagnostic_records()
            if item["event"] == "httpbearer_result"
        )
        self.assertTrue(parsed["authorization_header_present"])
        self.assertEqual(parsed["authorization_scheme"], "bearer")
        self.assertFalse(parsed["httpbearer_credentials_returned"])
        self.assertEqual(parsed["authorization_state"], "incomplete_bearer")


if __name__ == "__main__":
    unittest.main()
