import argparse
from collections import defaultdict

import firebase_admin
from firebase_admin import firestore

from app.services.class_constraints import (
    ADVISER_KEY_COLLECTION,
    CLASS_KEY_COLLECTION,
    adviser_key_id,
    class_key_id,
)
from app.services.school_year import current_school_year

CLASS_COLLECTION = "classes"


def migrate_class_metadata(database, school_year: str | None = None, dry_run=False):
    target_school_year = school_year or current_school_year()
    if (
        not isinstance(target_school_year, str)
        or len(target_school_year) != 9
        or target_school_year[4] != "-"
        or not target_school_year[:4].isdigit()
        or not target_school_year[5:].isdigit()
        or int(target_school_year[5:]) != int(target_school_year[:4]) + 1
    ):
        raise ValueError("School year must be a consecutive YYYY-YYYY range.")
    class_collection = database.collection(CLASS_COLLECTION)
    class_snapshots = list(class_collection.stream())
    classes = []
    duplicate_sections = defaultdict(list)
    duplicate_advisers = defaultdict(list)

    for snapshot in class_snapshots:
        data = snapshot.to_dict() or {}
        record_year = data.get("school_year") or target_school_year
        if (
            not isinstance(data.get("grade_level"), str)
            or not isinstance(data.get("section"), str)
            or not isinstance(record_year, str)
            or len(record_year) != 9
            or record_year[4] != "-"
            or not record_year[:4].isdigit()
            or not record_year[5:].isdigit()
            or int(record_year[5:]) != int(record_year[:4]) + 1
        ):
            raise ValueError(
                f"Class {snapshot.id} has invalid grade, section, or school year data."
            )

        identity = (
            data["grade_level"],
            data["section"].strip().casefold(),
            record_year,
        )
        duplicate_sections[identity].append(snapshot.id)
        if (
            data.get("status") == "active"
            and isinstance(data.get("lead_teacher_uid"), str)
            and data["lead_teacher_uid"]
        ):
            duplicate_advisers[
                (record_year, data["lead_teacher_uid"])
            ].append(snapshot.id)
        classes.append((snapshot, data, record_year))

    section_conflicts = [
        ids for ids in duplicate_sections.values() if len(ids) > 1
    ]
    adviser_conflicts = [
        ids for ids in duplicate_advisers.values() if len(ids) > 1
    ]
    if section_conflicts or adviser_conflicts:
        details = []
        if section_conflicts:
            details.append(f"duplicate section records: {section_conflicts}")
        if adviser_conflicts:
            details.append(f"teachers advising multiple active classes: {adviser_conflicts}")
        raise ValueError(
            "Resolve existing class conflicts before migration; no writes were made. "
            + "; ".join(details)
        )

    class_markers = {
        snapshot.id: snapshot.to_dict() or {}
        for snapshot in database.collection(CLASS_KEY_COLLECTION).stream()
    }
    adviser_markers = {
        snapshot.id: snapshot.to_dict() or {}
        for snapshot in database.collection(ADVISER_KEY_COLLECTION).stream()
    }
    operations = []
    updated_years = 0
    created_class_keys = 0
    created_adviser_keys = 0

    for snapshot, data, record_year in classes:
        class_key = class_key_id(
            data["grade_level"],
            data["section"],
            record_year,
        )
        existing_class_marker = class_markers.get(class_key, {})
        if existing_class_marker.get("class_id") not in (None, snapshot.id):
            raise ValueError(
                f"Class uniqueness marker conflict for class {snapshot.id}; no writes were made."
            )
        if existing_class_marker.get("class_id") != snapshot.id:
            operations.append(
                (
                    database.collection(CLASS_KEY_COLLECTION).document(class_key),
                    {"class_id": snapshot.id},
                )
            )
            created_class_keys += 1

        if not data.get("school_year"):
            operations.append(
                (
                    class_collection.document(snapshot.id),
                    {"school_year": record_year},
                )
            )
            updated_years += 1

        teacher_uid = data.get("lead_teacher_uid")
        if data.get("status") == "active" and teacher_uid:
            adviser_key = adviser_key_id(record_year, teacher_uid)
            existing_adviser_marker = adviser_markers.get(adviser_key, {})
            if existing_adviser_marker.get("class_id") not in (None, snapshot.id):
                raise ValueError(
                    f"Adviser marker conflict for class {snapshot.id}; no writes were made."
                )
            if existing_adviser_marker.get("class_id") != snapshot.id:
                operations.append(
                    (
                        database.collection(ADVISER_KEY_COLLECTION).document(
                            adviser_key
                        ),
                        {"class_id": snapshot.id},
                    )
                )
                created_adviser_keys += 1

    if dry_run:
        return {
            "school_year": target_school_year,
            "classes_scanned": len(classes),
            "school_years_to_backfill": updated_years,
            "class_keys_to_create": created_class_keys,
            "adviser_keys_to_create": created_adviser_keys,
            "dry_run": True,
        }

    for offset in range(0, len(operations), 400):
        batch = database.batch()
        for document, data in operations[offset : offset + 400]:
            batch.set(document, data, merge=True)
        batch.commit()

    return {
        "school_year": target_school_year,
        "classes_scanned": len(classes),
        "school_years_backfilled": updated_years,
        "class_keys_created": created_class_keys,
        "adviser_keys_created": created_adviser_keys,
        "dry_run": False,
    }


def main():
    parser = argparse.ArgumentParser(
        description="Backfill class school years and transactional uniqueness markers."
    )
    parser.add_argument(
        "--school-year",
        help="School year used for classes without one (defaults to the current year).",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Validate existing data and report changes without writing.",
    )
    args = parser.parse_args()

    if not firebase_admin._apps:
        firebase_admin.initialize_app()
    result = migrate_class_metadata(
        firestore.client(),
        school_year=args.school_year,
        dry_run=args.dry_run,
    )
    for key, value in result.items():
        print(f"{key}: {value}")


if __name__ == "__main__":
    main()
