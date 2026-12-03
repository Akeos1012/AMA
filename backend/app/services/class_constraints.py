import hashlib
import json

CLASS_KEY_COLLECTION = "class_unique_keys"
ADVISER_KEY_COLLECTION = "class_adviser_claims"


def class_key_id(grade_level: str, section: str, school_year: str) -> str:
    identity = [
        grade_level,
        section.strip().casefold(),
        school_year,
    ]
    encoded = json.dumps(identity, ensure_ascii=False, separators=(",", ":")).encode(
        "utf-8"
    )
    return hashlib.sha256(encoded).hexdigest()


def adviser_key_id(school_year: str, teacher_uid: str) -> str:
    encoded = json.dumps(
        [school_year, teacher_uid],
        ensure_ascii=False,
        separators=(",", ":"),
    ).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()
