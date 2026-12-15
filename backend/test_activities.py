"""Activities with file submissions (#32, #34)."""

import os
import shutil
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, SQLModel, create_engine, select

from app.api import activities, lessons
from app.api.auth import verify_firebase_token
from app.db.models import (
    ActivityFile,
    Class,
    ClassMembership,
    ClassTeacherAssignment,
    Subject,
    User,
)
from app.db.session import get_session
from app.services import file_storage

NOW = datetime.now(timezone.utc)
PDF = ("answer.pdf", b"%PDF-1.4 student work", "application/pdf")


class ActivitiesTest(unittest.TestCase):
    def setUp(self) -> None:
        self.upload_dir = tempfile.mkdtemp()
        self.env = patch.dict(os.environ, {"UPLOAD_DIR": self.upload_dir})
        self.env.start()
        self.engine = create_engine(
            "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
        )
        SQLModel.metadata.create_all(self.engine)
        with Session(self.engine) as session:
            session.add_all(
                [User(uid="t1", role="teacher", name="Teacher", created_at=NOW)]
                + [
                    User(uid=uid, role="student", name=name, created_at=NOW)
                    for uid, name in [("ana", "Ana"), ("ben", "Ben"), ("cara", "Cara")]
                ]
                + [Subject(id="sci", name="Science", code="SCI", teacher_ids=["t1"], created_at=NOW)]
                + [
                    Class(id=c, name=c, grade_level="7", section=c[-1].upper(), school_year="2026", created_at=NOW)
                    for c in ("7a", "7b", "7c")
                ]
            )
            session.commit()
            session.add_all(
                [
                    ClassTeacherAssignment(id=f"a{c}", class_id=c, subject_id="sci", teacher_uid="t1", created_at=NOW)
                    for c in ("7a", "7b", "7c")
                ]
                + [
                    ClassMembership(id=f"m{u}", class_id=c, student_uid=u, created_at=NOW)
                    for u, c in [("ana", "7a"), ("ben", "7b"), ("cara", "7c")]
                ]
            )
            session.commit()

        app = FastAPI()
        app.include_router(activities.router, prefix="/api")
        app.include_router(lessons.router, prefix="/api")

        def override_session():
            with Session(self.engine) as session:
                yield session

        self.token = {}
        app.dependency_overrides[get_session] = override_session
        app.dependency_overrides[verify_firebase_token] = lambda: dict(self.token)
        self.client = TestClient(app)
        self.firebase = patch(
            "app.services.lesson_access_service.firebase_auth.get_user",
            return_value=SimpleNamespace(disabled=False),
        )
        self.firebase.start()

    def tearDown(self) -> None:
        self.firebase.stop()
        self.env.stop()
        shutil.rmtree(self.upload_dir, ignore_errors=True)

    def as_(self, role, uid):
        self.token = {"role": role, "uid": uid}

    def stored_files(self):
        return [path for path in Path(self.upload_dir).rglob("*") if path.is_file()]

    def create(self, **overrides):
        self.as_("teacher", "t1")
        body = {
            "title": "Lab Report",
            "instructions": "Upload your report.",
            "subject_id": "sci",
            "class_id": "7a",
            "class_ids": ["7a", "7b"],
            "due_at": (NOW + timedelta(days=2)).isoformat(),
            "points": 50,
        }
        body.update(overrides)
        response = self.client.post("/api/activities", json=body)
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()

    def test_lesson_learning_objectives_persist_and_update(self) -> None:
        self.as_("teacher", "t1")
        body = {
            "title": "Energy transfer",
            "topic": "Cell energy",
            "subject_id": "sci",
            "class_id": "7a",
            "learning_objectives": [
                "Explain how cells transfer energy.",
                "Identify the role of ATP.",
            ],
            "content": {
                "schema_version": 1,
                "blocks": [
                    {"type": "paragraph", "text": "Cells transfer energy through ATP."}
                ],
            },
        }

        created = self.client.post("/api/lessons", json=body)
        self.assertEqual(created.status_code, 201, created.text)
        self.assertEqual(created.json()["learning_objectives"], body["learning_objectives"])

        updated_objectives = ["Describe ATP's role in energy transfer."]
        updated = self.client.patch(
            f"/api/lessons/{created.json()['id']}",
            json={"class_id": "7a", "learning_objectives": updated_objectives},
        )
        self.assertEqual(updated.status_code, 200, updated.text)
        self.assertEqual(updated.json()["learning_objectives"], updated_objectives)

        unrelated_update = self.client.patch(
            f"/api/lessons/{created.json()['id']}",
            json={"class_id": "7a", "topic": "Cellular energy"},
        )
        self.assertEqual(unrelated_update.status_code, 200, unrelated_update.text)
        self.assertEqual(
            unrelated_update.json()["learning_objectives"], updated_objectives
        )

        null_update = self.client.patch(
            f"/api/lessons/{created.json()['id']}",
            json={"class_id": "7a", "learning_objectives": None},
        )
        self.assertEqual(null_update.status_code, 422)

    def test_lesson_learning_objectives_are_bounded(self) -> None:
        self.as_("teacher", "t1")
        body = {
            "title": "Energy transfer",
            "topic": "Cell energy",
            "subject_id": "sci",
            "class_id": "7a",
            "content": {
                "schema_version": 1,
                "blocks": [
                    {"type": "paragraph", "text": "Cells transfer energy through ATP."}
                ],
            },
        }

        for objectives in (
            ["Objective"] * 11,
            ["x" * 501],
        ):
            with self.subTest(objective_count=len(objectives), objective_length=len(objectives[0])):
                response = self.client.post(
                    "/api/lessons",
                    json={**body, "learning_objectives": objectives},
                )
                self.assertEqual(response.status_code, 422)

    def publish(self, activity_id):
        self.as_("teacher", "t1")
        self.assertEqual(self.client.post(f"/api/activities/{activity_id}/publish").status_code, 200)

    def submit(self, activity_id, text=None, files=(PDF,)):
        return self.client.post(
            f"/api/student/activities/{activity_id}/submission",
            data={"text_response": text} if text is not None else {},
            files=[("files", item) for item in files],
        )

    def test_full_flow_visibility_submission_download_and_grading(self) -> None:
        activity = self.create()
        self.assertEqual(activity["class_ids"], ["7a", "7b"])

        # Teacher attachment.
        self.as_("teacher", "t1")
        response = self.client.post(
            f"/api/activities/{activity['id']}/files",
            files=[("files", ("rubric.pdf", b"%PDF rubric", "application/pdf"))],
        )
        attachment = response.json()["attachments"][0]

        # Draft: hidden from students.
        self.as_("student", "ana")
        self.assertEqual(self.client.get("/api/student/activities").json(), [])
        self.publish(activity["id"])

        self.as_("student", "ana")
        listed = self.client.get("/api/student/activities").json()
        self.assertEqual([(a["title"], a["state"], a["can_submit"]) for a in listed], [("Lab Report", "open", True)])
        self.assertEqual(self.client.get(f"/api/files/{attachment['id']}").content, b"%PDF rubric")

        # Cara (7-C) is not in the activity's sections.
        self.as_("student", "cara")
        self.assertEqual(self.client.get("/api/student/activities").json(), [])
        self.assertEqual(self.client.get(f"/api/student/activities/{activity['id']}").status_code, 404)
        self.assertEqual(self.client.get(f"/api/files/{attachment['id']}").status_code, 404)

        # Ana submits text + a file.
        self.as_("student", "ana")
        response = self.submit(activity["id"], text="My findings")
        self.assertEqual(response.status_code, 200, response.text)
        mine = response.json()
        self.assertEqual(mine["state"], "submitted")
        file_id = mine["submission"]["files"][0]["id"]
        download = self.client.get(f"/api/files/{file_id}")
        self.assertEqual(download.content, PDF[1])
        self.assertIn("attachment", download.headers["content-disposition"])
        self.assertEqual(download.headers["x-content-type-options"], "nosniff")

        # Ben cannot download Ana's file; the teacher can.
        self.as_("student", "ben")
        self.assertEqual(self.client.get(f"/api/files/{file_id}").status_code, 404)
        self.as_("teacher", "t1")
        self.assertEqual(self.client.get(f"/api/files/{file_id}").status_code, 200)

        # Roster across both sections.
        roster = self.client.get(f"/api/activities/{activity['id']}/submissions").json()
        self.assertEqual(
            [(row["name"], row["section"], row["state"]) for row in roster["students"]],
            [("Ana", "A", "submitted"), ("Ben", "B", "missing")],
        )
        self.assertEqual(roster["activity"]["submitted_count"], 1)

        # Grading.
        url = f"/api/activities/{activity['id']}/submissions/ana/grade"
        self.assertEqual(self.client.put(url, json={"score": 51}).status_code, 422)
        self.assertEqual(self.client.put(f"/api/activities/{activity['id']}/submissions/ben/grade", json={"score": 1}).status_code, 404)
        row = self.client.put(url, json={"score": 45, "feedback": " Good work "}).json()
        self.assertEqual((row["state"], row["submission"]["score"], row["submission"]["feedback"]), ("graded", 45, "Good work"))
        self.assertEqual(self.client.patch(f"/api/activities/{activity['id']}", json={"points": 40}).status_code, 409)

        # After grading the student sees it and can no longer resubmit.
        self.as_("student", "ana")
        view = self.client.get(f"/api/student/activities/{activity['id']}").json()
        self.assertEqual((view["state"], view["can_submit"], view["submission"]["score"]), ("graded", False, 45))
        self.assertEqual(self.submit(activity["id"], text="again").status_code, 409)

        # Activities with submissions cannot be deleted.
        self.as_("teacher", "t1")
        self.assertEqual(self.client.delete(f"/api/activities/{activity['id']}").status_code, 409)

    def test_file_rules(self) -> None:
        activity = self.create()
        self.publish(activity["id"])
        self.as_("student", "ana")

        # Disallowed type: rejected and nothing written to disk.
        response = self.submit(activity["id"], files=[PDF, ("virus.exe", b"MZ", "application/octet-stream")])
        self.assertEqual(response.status_code, 422)
        self.assertIn("not an allowed file type", response.json()["detail"])
        self.assertEqual(self.stored_files(), [])

        # Too large.
        with patch.object(file_storage, "MAX_FILE_BYTES", 10):
            response = self.submit(activity["id"], files=[("big.pdf", b"x" * 11, "application/pdf")])
        self.assertEqual(response.status_code, 413)
        self.assertEqual(self.stored_files(), [])

        # Too many files.
        response = self.submit(activity["id"], files=[(f"f{i}.txt", b"x", "text/plain") for i in range(6)])
        self.assertEqual(response.status_code, 422)

        # Nothing at all.
        self.assertEqual(self.submit(activity["id"], text="  ", files=()).status_code, 422)

        # A path in the filename is stripped; the file is stored under a random key.
        response = self.submit(activity["id"], files=[("../../etc/evil.pdf", b"%PDF", "application/pdf")])
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["submission"]["files"][0]["original_name"], "evil.pdf")
        stored = self.stored_files()
        self.assertEqual(len(stored), 1)
        self.assertTrue(str(stored[0].resolve()).startswith(str(Path(self.upload_dir).resolve())))
        self.assertNotIn("evil", stored[0].name)

        # The student can remove their own file before grading.
        file_id = response.json()["submission"]["files"][0]["id"]
        response = self.client.delete(f"/api/student/activities/{activity['id']}/submission/files/{file_id}")
        self.assertEqual(response.json()["submission"]["files"], [])
        self.assertEqual(self.stored_files(), [])

    def test_due_dates_and_late_submissions(self) -> None:
        closed = self.create(title="Closed", due_at=(NOW - timedelta(hours=1)).isoformat())
        late_ok = self.create(title="Late OK", due_at=(NOW - timedelta(hours=1)).isoformat(), allow_late_submissions=True)
        for item in (closed, late_ok):
            self.publish(item["id"])

        self.as_("student", "ana")
        states = {a["title"]: (a["state"], a["can_submit"]) for a in self.client.get("/api/student/activities").json()}
        self.assertEqual(states, {"Closed": ("closed", False), "Late OK": ("missing", True)})
        self.assertEqual(self.submit(closed["id"]).status_code, 409)
        response = self.submit(late_ok["id"])
        self.assertEqual((response.json()["state"], response.json()["submission"]["late"]), ("late", True))

    def test_module_gating_and_teacher_checks(self) -> None:
        self.as_("teacher", "t1")
        module = self.client.post(
            "/api/modules",
            json={"title": "Unit 1", "subject_id": "sci", "class_id": "7a", "class_ids": ["7a"]},
        ).json()
        # Sections must fit inside the module's sections.
        self.as_("teacher", "t1")
        self.assertEqual(
            self.client.post(
                "/api/activities",
                json={"title": "X", "subject_id": "sci", "class_id": "7a", "class_ids": ["7a", "7b"], "module_id": module["id"]},
            ).status_code,
            422,
        )
        activity = self.create(class_ids=["7a"], module_id=module["id"])
        self.publish(activity["id"])

        self.as_("student", "ana")
        self.assertEqual(self.client.get("/api/student/activities").json(), [])  # module still draft
        self.as_("teacher", "t1")
        self.client.post(f"/api/modules/{module['id']}/publish")
        self.as_("student", "ana")
        self.assertEqual(len(self.client.get("/api/student/activities").json()), 1)

        # Students cannot use teacher endpoints.
        self.assertEqual(self.client.get("/api/activities").status_code, 403)
        self.assertEqual(
            self.client.put(f"/api/activities/{activity['id']}/submissions/ana/grade", json={"score": 1}).status_code,
            403,
        )

    def test_deleting_an_activity_removes_its_attachments(self) -> None:
        activity = self.create()
        self.as_("teacher", "t1")
        self.client.post(
            f"/api/activities/{activity['id']}/files",
            files=[("files", ("guide.docx", b"PK guide", "application/octet-stream"))],
        )
        self.assertEqual(len(self.stored_files()), 1)
        self.assertEqual(self.client.delete(f"/api/activities/{activity['id']}").status_code, 204)
        self.assertEqual(self.stored_files(), [])
        with Session(self.engine) as session:
            self.assertEqual(session.exec(select(ActivityFile)).all(), [])


if __name__ == "__main__":
    unittest.main()
