"""Student photo: R2 only, never DB bytes (owner decision 2027-01-02).

Upload (students.manage, branch-scoped) sniffs, decodes and re-encodes
to WebP <=512px / <=512 KB, stores it in the private R2 bucket under
`tenants/{tenant_id}/students/{student_id}/photo-{uuid}.webp`, and keeps
only key + metadata on the student row (migration 0076). Reading
(students.view, branch-scoped) proxies the bytes through this authorised
endpoint with no-store headers: a child's photo never gets a public or
signed URL. Without R2 env configured the upload answers 503 — there is
deliberately no DB fallback for photos.
"""

import hashlib
import io
from dataclasses import dataclass
from typing import Annotated, Any
from uuid import UUID

import anyio
from fastapi import APIRouter, HTTPException, Request, Response
from PIL import Image, ImageOps
from pydantic import BaseModel
from sqlalchemy import text

from app.core.logo import sniff
from app.core.rbac import Access, guard, not_found
from app.core.storage import (
    StorageError,
    delete_object_best_effort,
    fetch_object,
    get_storage,
    student_photo_key,
)
from app.core.tenancy import CurrentTenantDB
from app.modules.students.common import DENIED_RESP, require_branch
from app.modules.students.people import MANAGE, VIEW

router = APIRouter(tags=["students: photo"], responses=DENIED_RESP)

MAX_UPLOAD_BYTES = 5 * 1024 * 1024
MAX_STORED_BYTES = 512 * 1024
STORED_MAX_SIDE = 512
MIN_SIDE = 100
MAX_PIXELS = 25_000_000


class PhotoError(ValueError):
    """The upload is not an acceptable student photo; shown to the user."""


@dataclass(frozen=True)
class ProcessedPhoto:
    data: bytes
    content_type: str = "image/webp"

    @property
    def sha256(self) -> str:
        return hashlib.sha256(self.data).hexdigest()


def process_photo(data: bytes) -> ProcessedPhoto:
    if not data:
        raise PhotoError("the file is empty")
    if len(data) > MAX_UPLOAD_BYTES:
        raise PhotoError("the photo is too large: 5 MB at most")
    if sniff(data) not in ("image/png", "image/jpeg", "image/webp"):
        raise PhotoError("use a JPG, PNG or WebP photo")
    try:
        with Image.open(io.BytesIO(data)) as probe:
            width, height = probe.size
            if probe.format not in ("PNG", "JPEG", "WEBP", "MPO"):
                raise PhotoError("use a JPG, PNG or WebP photo")
            if width < MIN_SIDE or height < MIN_SIDE:
                raise PhotoError(f"the photo is too small: at least {MIN_SIDE}x{MIN_SIDE} px")
            if width * height > MAX_PIXELS:
                raise PhotoError("the photo is too big: try a smaller photo")
            probe.verify()
        with Image.open(io.BytesIO(data)) as image:
            image.seek(0)
            frame = ImageOps.exif_transpose(image)
            frame.load()
            frame = frame.convert("RGB").copy()
    except PhotoError:
        raise
    except Exception as exc:
        raise PhotoError("that photo could not be read: try another file") from exc
    frame.thumbnail((STORED_MAX_SIDE, STORED_MAX_SIDE), Image.Resampling.LANCZOS)
    for quality in (82, 72, 62, 52):
        out = io.BytesIO()
        frame.save(out, "WEBP", quality=quality, method=6)
        stored = out.getvalue()
        if len(stored) <= MAX_STORED_BYTES:
            return ProcessedPhoto(stored)
    raise PhotoError("the photo is too large after compression: use a simpler photo")


process_student_photo = process_photo  # student-photo name kept for callers/tests


class StudentPhotoOut(BaseModel):
    has_photo: bool
    photo_sha256: str | None = None


async def _student_photo_row(
    db: CurrentTenantDB, access: Access, student_id: UUID, key: str
) -> Any:
    row = (
        await db.session.execute(
            text(
                "SELECT branch_id, photo_storage_key, photo_content_type,"
                " photo_sha256, photo_byte_size FROM students WHERE id = :id"
            ),
            {"id": student_id},
        )
    ).first()
    if row is None:
        raise not_found("student")
    require_branch(access, key, row.branch_id, "student")
    return row


async def read_photo_body(request: Request) -> bytes:
    declared = request.headers.get("content-length", "")
    if declared.isdigit() and int(declared) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="the photo is too large: 5 MB at most")
    chunks = bytearray()
    async for chunk in request.stream():
        chunks += chunk
        if len(chunks) > MAX_UPLOAD_BYTES:
            raise HTTPException(status_code=413, detail="the photo is too large: 5 MB at most")
    return bytes(chunks)


@router.put("/{student_id}/photo", operation_id="uploadStudentPhoto")
async def upload_student_photo(
    student_id: UUID,
    request: Request,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> StudentPhotoOut:
    """Upload/replace a student's photo (raw JPG/PNG/WebP, 5 MB max,
    stored compressed in R2). students.manage in the student's branch."""
    row = await _student_photo_row(db, access, student_id, MANAGE)
    storage = get_storage()
    if storage is None:
        raise HTTPException(status_code=503, detail="photo storage is not set up yet")
    try:
        processed = await anyio.to_thread.run_sync(process_photo, await read_photo_body(request))
    except PhotoError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    key = student_photo_key(db.tenant_id, student_id)
    try:
        await storage.put(key, processed.data, processed.content_type)
    except StorageError:
        raise HTTPException(status_code=502, detail="photo storage unavailable") from None
    try:
        await db.session.execute(
            text(
                "UPDATE students SET photo_storage_key = :key,"
                " photo_content_type = :ct, photo_sha256 = :sha,"
                " photo_byte_size = :bytes WHERE id = :id"
            ),
            {
                "key": key,
                "ct": processed.content_type,
                "sha": processed.sha256,
                "bytes": len(processed.data),
                "id": student_id,
            },
        )
    except Exception:
        await delete_object_best_effort(key, db.tenant_id)
        raise
    await db.session.commit()
    await delete_object_best_effort(row.photo_storage_key, db.tenant_id)
    return StudentPhotoOut(has_photo=True, photo_sha256=processed.sha256)


@router.get("/{student_id}/photo", operation_id="getStudentPhoto", response_class=Response)
async def get_student_photo(
    student_id: UUID, db: CurrentTenantDB, access: Annotated[Access, guard(VIEW)]
) -> Response:
    """The student's photo bytes (students.view in branch; no-store)."""
    row = await _student_photo_row(db, access, student_id, VIEW)
    if not row.photo_storage_key:
        raise HTTPException(status_code=404, detail="no photo")
    try:
        data = await fetch_object(
            row.photo_storage_key,
            db.tenant_id,
            max_bytes=row.photo_byte_size,
            expected_sha256=row.photo_sha256,
        )
    except StorageError:
        raise HTTPException(status_code=502, detail="student photo unavailable") from None
    return Response(
        content=data,
        media_type=row.photo_content_type,
        headers={
            "ETag": f'"{row.photo_sha256}"',
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'; sandbox",
            "Content-Disposition": "inline",
        },
    )


@router.delete("/{student_id}/photo", operation_id="removeStudentPhoto")
async def remove_student_photo(
    student_id: UUID, db: CurrentTenantDB, access: Annotated[Access, guard(MANAGE)]
) -> StudentPhotoOut:
    """Remove a student's photo (row cleared, R2 object deleted)."""
    row = await _student_photo_row(db, access, student_id, MANAGE)
    if row.photo_storage_key:
        await db.session.execute(
            text(
                "UPDATE students SET photo_storage_key = NULL,"
                " photo_content_type = NULL, photo_sha256 = NULL,"
                " photo_byte_size = NULL WHERE id = :id"
            ),
            {"id": student_id},
        )
        await db.session.commit()
        await delete_object_best_effort(row.photo_storage_key, db.tenant_id)
    return StudentPhotoOut(has_photo=False)


PhotoOut = StudentPhotoOut  # shared staff/student photo response shape
