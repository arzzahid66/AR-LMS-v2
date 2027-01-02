"""Env-driven wiring between the app and R2.

`get_storage()` returns None when the R2 env vars are absent (local dev,
tests, or before the owner sets them): callers then keep the existing DB
bytea fallback for proofs/backgrounds. Student photos have no DB column
by design, so that endpoint answers 503 until R2 is configured.

When R2 is configured but a put fails, `put_object_or_none` logs and
returns None so proof/background uploads still succeed via the DB
fallback instead of losing a parent's payment claim to a storage outage.
The row then has data set and storage_key NULL, which is exactly how a
live check tells the two paths apart.
"""

import logging
from functools import lru_cache
from uuid import UUID

from app.core.config import get_settings
from app.core.storage.client import R2Storage, StorageError
from app.core.storage.keys import key_belongs_to_tenant

log = logging.getLogger(__name__)

_ENV_NAMES = (
    "R2_ACCOUNT_ID",
    "R2_BUCKET_NAME",
    "R2_ENDPOINT",
    "R2_ACCESS_KEY_ID",
    "R2_SECRET_ACCESS_KEY",
)


@lru_cache
def get_storage() -> R2Storage | None:
    settings = get_settings()
    values = {
        "R2_ACCOUNT_ID": settings.r2_account_id,
        "R2_BUCKET_NAME": settings.r2_bucket_name,
        "R2_ENDPOINT": settings.r2_endpoint,
        "R2_ACCESS_KEY_ID": settings.r2_access_key_id,
        "R2_SECRET_ACCESS_KEY": (
            settings.r2_secret_access_key.get_secret_value()
            if settings.r2_secret_access_key
            else None
        ),
    }
    missing = [name for name in _ENV_NAMES if not (values[name] or "").strip()]
    if missing:
        if len(missing) < len(_ENV_NAMES):
            # Names only, never values: a half-set config is an operator typo.
            log.warning("R2 storage not configured; missing env vars: %s", ", ".join(missing))
        return None
    try:
        return R2Storage(
            account_id=(values["R2_ACCOUNT_ID"] or "").strip(),
            endpoint=values["R2_ENDPOINT"] or "",
            bucket=(values["R2_BUCKET_NAME"] or "").strip(),
            access_key_id=(values["R2_ACCESS_KEY_ID"] or "").strip(),
            secret_access_key=(values["R2_SECRET_ACCESS_KEY"] or "").strip(),
        )
    except StorageError as exc:
        log.warning("R2 storage not configured: %s", exc)
        return None


def storage_configured() -> bool:
    return get_storage() is not None


async def put_object_or_none(key: str, data: bytes, content_type: str) -> str | None:
    """Upload and return the key, or None to use the DB fallback."""
    storage = get_storage()
    if storage is None:
        return None
    try:
        await storage.put(key, data, content_type)
    except StorageError as exc:
        log.warning("R2 upload failed, falling back to DB storage: %s", exc)
        return None
    return key


async def fetch_object(key: str, tenant_id: UUID, *, max_bytes: int, expected_sha256: str) -> bytes:
    """Fetch one object, refusing keys outside this tenant's prefix."""
    if not key_belongs_to_tenant(key, tenant_id):
        raise StorageError("storage key is outside this school's prefix")
    storage = get_storage()
    if storage is None:
        raise StorageError("object storage is not configured")
    return await storage.get(key, max_bytes=max_bytes, expected_sha256=expected_sha256)


async def delete_object_best_effort(key: str | None, tenant_id: UUID) -> None:
    """Delete after the DB no longer points at the object. Never raises:
    an orphaned private object is a cleanup job, not a failed request."""
    if not key or not key_belongs_to_tenant(key, tenant_id):
        return
    storage = get_storage()
    if storage is None:
        return
    try:
        await storage.delete(key)
    except StorageError as exc:
        log.warning("R2 delete failed (orphaned object): %s", exc)
