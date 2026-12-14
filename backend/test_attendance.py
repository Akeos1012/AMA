"""Teachers record student attendance per class, subject and day (#24 HRIS)."""

import unittest
from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, SQLModel, create_engine

from app.api import teacher_portal
from app.api.auth import verify_firebase_token
from app.db.models import Class, ClassMembership, ClassTeacherAssignment, Subject, User
from app.db.session import get_session
from app.services import attendance_service

NOW = datetime.now(timezone.utc)
TODAY = attendance_service.manila_today()


class AttendanceApiTest(unittest.TestCase):
    def setUp(self) -> None:
        self.engine = create_engine(
            "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
        )
        SQLModel.metadata.create_all(self.engine)
        with Session(self.engine) as session:
            session.add_all(
                [User(uid=u, role="teacher", name=n, created_at=NOW) for u, n in [("t1", "T1"), ("t2", "T2")]]
                + [User(uid=u, role="student", name=n, created_at=NOW) for u, n in [("s1", "Ben"), ("s2", "Ana"), ("s9", "Other")]]
                + [Subject(id="math", name="Math", code="M", teacher_ids=["t1", "t2"], created_at=NOW)]
                + [Class(id=c, name=c, grade_level="7", section=c, school_year="2026", created_at=NOW) for c in ("7a", "7b")]
            )
            session.commit()
            session.add_all(
                [
                    ClassTeacherAssignment(id="a1", class_id="7a", subject_id="math", teacher_uid="t1", created_at=NOW),
                    ClassTeacherAssignment(id="a2", class_id="7b", subject_id="math", teacher_uid="t2", created_at=NOW),
                    ClassMembership(id="m1", class_id="7a", student_uid="s1", created_at=NOW),
                    ClassMembership(id="m2", class_id="7a", student_uid="s2", created_at=NOW),
                    ClassMembership(id="m9", class_id="7b", student_uid="s9", created_at=NOW),
                ]
            )
            session.commit()

        app = FastAPI()
        app.include_router(teacher_portal.router, prefix="/api")

        def override_session():
            with Session(self.engine) as session:
                yield session

        self.token = {"uid": "t1", "role": "teacher"}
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

    def day(self, day=TODAY, class_id="7a"):
        return self.client.get(
            "/api/teacher/attendance",
            params={"class_id": class_id, "subject_id": "math", "attendance_date": day.isoformat()},
        )

    def save(self, records, day=TODAY, class_id="7a"):
        return self.client.put(
            "/api/teacher/attendance",
            json={
                "class_id": class_id,
                "subject_id": "math",
                "attendance_date": day.isoformat(),
                "records": records,
            },
        )

    def test_roster_save_update_and_summary(self) -> None:
        response = self.day()
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertFalse(body["recorded"])
        self.assertEqual([(s["name"], s["status"]) for s in body["students"]], [("Ana", None), ("Ben", None)])

        response = self.save(
            [
                {"student_uid": "s1", "status": "late", "remarks": " traffic "},
                {"student_uid": "s2", "status": "present"},
            ]
        )
        self.assertEqual(response.status_code, 200, response.text)
        rows = {s["name"]: s for s in response.json()["students"]}
        self.assertEqual((rows["Ben"]["status"], rows["Ben"]["remarks"]), ("late", "traffic"))

        # Saving the same day again updates instead of duplicating.
        yesterday = TODAY - timedelta(days=1)
        self.save([{"student_uid": "s1", "status": "present"}])
        self.save([{"student_uid": "s1", "status": "absent"}, {"student_uid": "s2", "status": "present"}], day=yesterday)

        summary = self.client.get(
            "/api/teacher/attendance/summary",
            params={"class_id": "7a", "subject_id": "math", "date_from": yesterday.isoformat(), "date_to": TODAY.isoformat()},
        ).json()
        self.assertEqual(summary["session_dates"], [yesterday.isoformat(), TODAY.isoformat()])
        ben = next(row for row in summary["students"] if row["name"] == "Ben")
        self.assertEqual((ben["present"], ben["absent"], ben["days_recorded"], ben["attendance_rate"]), (1, 1, 2, 50.0))

    def test_rejections(self) -> None:
        # Another teacher's class.
        self.assertEqual(self.day(class_id="7b").status_code, 403)
        # Student not in this class.
        self.assertEqual(self.save([{"student_uid": "s9", "status": "present"}]).status_code, 422)
        # Future date.
        self.assertEqual(
            self.save([{"student_uid": "s1", "status": "present"}], day=TODAY + timedelta(days=1)).status_code,
            422,
        )
        # Unknown status.
        self.assertEqual(self.save([{"student_uid": "s1", "status": "sleeping"}]).status_code, 422)
        # Students cannot use it.
        self.token = {"uid": "s1", "role": "student"}
        self.assertEqual(self.day().status_code, 403)

    def test_today_follows_manila_time(self) -> None:
        # 23:30 UTC is already the next day in Manila.
        late_utc = datetime(2026, 12, 14, 23, 30, tzinfo=timezone.utc)
        with patch.object(attendance_service, "datetime") as fake:
            fake.now.side_effect = lambda tz=None: late_utc.astimezone(tz)
            self.assertEqual(attendance_service.manila_today(), date(2026, 12, 15))


if __name__ == "__main__":
    unittest.main()
