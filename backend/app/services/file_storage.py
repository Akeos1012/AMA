"""Stores uploaded files on the server's disk (UPLOAD_DIR).

Files are saved under a random key, never under a name the user chose, and
only the database knows which key belongs to which upload. Set UPLOAD_DIR
to a folder outside the git checkout on the VPS (e.g. /var/lib/ama-lms/uploads)
and include it in backups.
"""

import os
import re
import uuid
from pathlib import Path

from fastapi import HTTPException, UploadFile

# Upload size limit in MB. The VPS nginx currently accepts request bodies of
# about 1 MB, so the default matches it; raise MAX_UPLOAD_MB together with
# nginx's client_max_body_size.
MAX_UPLOAD_MB = max(1, int(os.getenv("MAX_UPLOAD_MB", "1") or "1"))
MAX_FILE_BYTES = MAX_UPLOAD_MB * 1024 * 1024
MAX_FILES = 5
CHUNK_BYTES = 1024 * 1024

# extension -> content type we serve it as
ALLOWED_TYPES = {
    ".pdf": "application/pdf",
    ".doc": "application/msword",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".ppt": "application/vnd.ms-powerpoint",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ".xls": "application/vnd.ms-excel",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".txt": "text/plain",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
}
ALLOWED_LABEL = "PDF, Word, PowerPoint, Excel, TXT, JPG or PNG"
_KEY_PATTERN = re.compile(r"^[0-9a-f]{32}$")


def upload_root() -> Path:
    configured = os.getenv("UPLOAD_DIR")
    root = Path(configured) if configured else Path(__file__).resolve().parents[2] / "uploads"
    root.mkdir(parents=True, exist_ok=True)
    return root


def _path_for(storage_key: str) -> Path:
    if not _KEY_PATTERN.match(storage_key):
        raise ValueError("Invalid storage key.")
    return upload_root() / storage_key[:2] / storage_key


def clean_filename(name: str | None) -> str:
    """A display name safe for headers: no path, no control characters."""
    base = Path((name or "").replace("\\", "/")).name
    base = re.sub(r"[\x00-\x1f\x7f\"]", "", base).strip()
    return base[:150] or "file"


def check_type(filename: str) -> tuple[str, str]:
    """Return (clean name, content type) or reject the file type."""
    name = clean_filename(filename)
    extension = Path(name).suffix.lower()
    if extension not in ALLOWED_TYPES:
        raise HTTPException(
            status_code=422,
            detail=f'"{name}" is not an allowed file type. Use {ALLOWED_LABEL}.',
        )
    return name, ALLOWED_TYPES[extension]


async def save_upload(upload: UploadFile) -> tuple[str, str, str, int]:
    """Validate and write an upload. Returns (storage_key, name, content type, size)."""
    name, content_type = check_type(upload.filename or "")
    storage_key = uuid.uuid4().hex
    path = _path_for(storage_key)
    path.parent.mkdir(parents=True, exist_ok=True)
    size = 0
    try:
        with path.open("wb") as handle:
            while chunk := await upload.read(CHUNK_BYTES):
                size += len(chunk)
                if size > MAX_FILE_BYTES:
                    raise HTTPException(
                        status_code=413,
                        detail=f'"{name}" is larger than {MAX_FILE_BYTES // (1024 * 1024)} MB.',
                    )
                handle.write(chunk)
        if size == 0:
            raise HTTPException(status_code=422, detail=f'"{name}" is empty.')
    except BaseException:
        path.unlink(missing_ok=True)
        raise
    return storage_key, name, content_type, size


def stored_path(storage_key: str) -> Path:
    path = _path_for(storage_key)
    if not path.is_file():
        raise HTTPException(status_code=404, detail="The file is no longer available.")
    return path


def delete_stored(storage_key: str) -> None:
    try:
        _path_for(storage_key).unlink(missing_ok=True)
    except ValueError:
        pass
