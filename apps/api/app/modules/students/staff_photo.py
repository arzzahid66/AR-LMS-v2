"""Staff photo: R2 only, never DB bytes (mirrors students/photo.py, 0077).

Permissions follow the existing staff profile rules: only the office
edits records (`staff.manage` in the person's branch changes/removes
the photo; a linked login's own profile `/staff/me` is read-only, so
self-service photo change is NOT allowed). Reading needs `staff.view`
in branch, or being the person themselves (they already read their
own profile). Bytes proxy through this authorised endpoint, no-store;
never a public or signed URL. Without R2 env the upload answers 503.
"""

from typing import Annotated, Any
from uuid import UUID

import anyio
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from sqlalchemy import text

from app.core.rbac import Access, guard, load_access, load_own_staff, not_found
from app.core.storage import (
    StorageError,
    delete_object_best_effort,
    fetch_object,
    get_storage,
    staff_photo_key,
)
from app.core.tenancy import CurrentTenantDB
from app.modules.students.common import DENIED_RESP, require_branch
from app.modules.students.photo import PhotoError, PhotoOut, process_photo, read_photo_body
from app.modules.students.staff import MANAGE, VIEW

router = APIRouter(tags=["students: staff photo"], responses=DENIED_RESP)


async def _viewer(db: CurrentTenantDB, staff_id: UUID) -> Access | None:
    """The person themselves (None), or staff.view holders (branch
    checked by the caller). Own record first: holding staff.view only
    in another branch must not shadow the own-record read. Anyone else
    gets the plain guard 403, the same answer for every id, so nothing
    can be enumerated."""
    if db.user_id is None:  # unreachable: CurrentTenantDB always authenticates
        raise HTTPException(status_code=401, detail="not authenticated")
    own = await load_own_staff(db.session, db.user_id)
    if own is not None and own.staff_id == staff_id:
        return None
    access = await load_access(db.session, db.user_id)
    if access.has(VIEW):
        return access
    raise HTTPException(status_code=403, detail="permission denied")


_viewer.permission = VIEW  # type: ignore[attr-defined]  # route-coverage test


async def _staff_photo_row(db: CurrentTenantDB, staff_id: UUID) -> Any:
    row = (
        await db.session.execute(
            text(
                "SELECT branch_id, photo_storage_key, photo_content_type,"
                " photo_sha256, photo_byte_size FROM staff WHERE id = :id"
            ),
            {"id": staff_id},
        )
    ).first()
    if row is None:
        raise not_found("staff")
    return row


@router.put("/staff/{staff_id}/photo", operation_id="uploadStaffPhoto")
async def upload_staff_photo(
    staff_id: UUID,
    request: Request,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> PhotoOut:
    """Upload/replace a staff photo (raw JPG/PNG/WebP, 5 MB max, stored
    compressed in R2). staff.manage in the person's branch only."""
    row = await _staff_photo_row(db, staff_id)
    require_branch(access, MANAGE, row.branch_id, "staff")
    storage = get_storage()
    if storage is None:
        raise HTTPException(status_code=503, detail="photo storage is not set up yet")
    try:
        processed = await anyio.to_thread.run_sync(process_photo, await read_photo_body(request))
    except PhotoError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    key = staff_photo_key(db.tenant_id, staff_id)
    try:
        await storage.put(key, processed.data, processed.content_type)
    except StorageError:
        raise HTTPException(status_code=502, detail="photo storage unavailable") from None
    try:
        await db.session.execute(
            text(
                "UPDATE staff SET photo_storage_key = :key,"
                " photo_content_type = :ct, photo_sha256 = :sha,"
                " photo_byte_size = :bytes WHERE id = :id"
            ),
            {
                "key": key,
                "ct": processed.content_type,
                "sha": processed.sha256,
                "bytes": len(processed.data),
                "id": staff_id,
            },
        )
    except Exception:
        await delete_object_best_effort(key, db.tenant_id)
        raise
    await db.session.commit()
    await delete_object_best_effort(row.photo_storage_key, db.tenant_id)
    return PhotoOut(has_photo=True, photo_sha256=processed.sha256)


@router.get("/staff/{staff_id}/photo", operation_id="getStaffPhoto", response_class=Response)
async def get_staff_photo(
    staff_id: UUID,
    db: CurrentTenantDB,
    viewer: Annotated[Access | None, Depends(_viewer)],
) -> Response:
    """The staff photo bytes (staff.view in branch, or own; no-store)."""
    row = await _staff_photo_row(db, staff_id)
    if viewer is not None:
        require_branch(viewer, VIEW, row.branch_id, "staff")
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
        raise HTTPException(status_code=502, detail="staff photo unavailable") from None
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


@router.delete("/staff/{staff_id}/photo", operation_id="removeStaffPhoto")
async def remove_staff_photo(
    staff_id: UUID, db: CurrentTenantDB, access: Annotated[Access, guard(MANAGE)]
) -> PhotoOut:
    """Remove a staff photo (row cleared, R2 object deleted)."""
    row = await _staff_photo_row(db, staff_id)
    require_branch(access, MANAGE, row.branch_id, "staff")
    if row.photo_storage_key:
        await db.session.execute(
            text(
                "UPDATE staff SET photo_storage_key = NULL,"
                " photo_content_type = NULL, photo_sha256 = NULL,"
                " photo_byte_size = NULL WHERE id = :id"
            ),
            {"id": staff_id},
        )
        await db.session.commit()
        await delete_object_best_effort(row.photo_storage_key, db.tenant_id)
    return PhotoOut(has_photo=False)
