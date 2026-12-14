"""A teacher cannot be scheduled in two classes at the same time (#21)."""

import unittest
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import patch

from fastapi import HTTPException
from sqlmodel import Session, SQLModel, create_engine

from app.api.admin_classes import validate_class_schedule
from app.db.models import Class, Subject, User

NOW = datetime.now(timezone.utc)


def entry(entry_id, teacher, day="Monday", start="08:00", end="09:00"):
    return {
        "id": entry_id,
        "day": day,
        "start_time": start,
        "end_time": end,
        "subject_id": "math",
        "teacher_uid": teacher,
    }


class TeacherDoubleBookingTest(unittest.TestCase):
    def setUp(self) -> None:
        self.engine = create_engine("sqlite://")
        SQLModel.metadata.create_all(self.engine)
        self.session = Session(self.engine)
        self.session.add_all(
            [
                User(uid="t1", role="teacher", name="Ms. Cruz", created_at=NOW),
                User(uid="t2", role="teacher", name="Mr. Reyes", created_at=NOW),
                Subject(
                    id="math",
                    name="Math",
                    code="MATH",
                    teacher_ids=["t1", "t2"],
                    grade_levels=["Grade 7"],
                    created_at=NOW,
                ),
                Class(
                    id="7a",
                    name="Grade 7 - A",
                    grade_level="Grade 7",
                    section="A",
                    school_year="2026-2027",
                    schedule=[entry("a1", "t1")],
                    created_at=NOW,
                ),
                Class(
                    id="7c-old",
                    name="Grade 7 - C",
                    grade_level="Grade 7",
                    section="C",
                    school_year="2025-2026",
                    schedule=[entry("c1", "t1")],
                    created_at=NOW,
                ),
            ]
        )
        self.session.commit()
        accounts = {
            "t1": SimpleNamespace(disabled=False, custom_claims={"role": "teacher"}),
            "t2": SimpleNamespace(disabled=False, custom_claims={"role": "teacher"}),
        }
        self.firebase = patch(
            "app.api.admin_classes.firebase_auth.get_user",
            side_effect=lambda uid: accounts[uid],
        )
        self.firebase.start()

    def tearDown(self) -> None:
        self.firebase.stop()
        self.session.close()

    def validate(self, schedule, class_id="7b", school_year="2026-2027"):
        validate_class_schedule(
            self.session,
            "active",
            "Grade 7",
            schedule,
            class_id=class_id,
            school_year=school_year,
        )

    def test_same_teacher_overlapping_in_another_class_is_rejected(self) -> None:
        with self.assertRaises(HTTPException) as raised:
            self.validate([entry("b1", "t1", start="08:30", end="09:30")])
        self.assertEqual(raised.exception.status_code, 409)
        self.assertIn("Ms. Cruz is already scheduled in Grade 7 - A", raised.exception.detail)
        self.assertIn("Monday 08:00-09:00", raised.exception.detail)

    def test_allowed_cases(self) -> None:
        # Back-to-back is fine (09:00 end, 09:00 start).
        self.validate([entry("b1", "t1", start="09:00", end="10:00")])
        # Different day.
        self.validate([entry("b1", "t1", day="Tuesday")])
        # Different teacher at the same time.
        self.validate([entry("b1", "t2")])
        # Editing class 7-A itself does not conflict with its own entries.
        self.validate([entry("a1", "t1")], class_id="7a")
        # The 2025-2026 class is a different school year.
        self.validate([entry("b1", "t1")], school_year="2024-2025")

    def test_inactive_other_class_is_ignored(self) -> None:
        other = self.session.get(Class, "7a")
        other.status = "inactive"
        self.session.add(other)
        self.session.commit()
        self.validate([entry("b1", "t1")])


if __name__ == "__main__":
    unittest.main()
