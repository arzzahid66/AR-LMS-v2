"""Tenant-scoped object keys.

Every key starts `tenants/{tenant_id}/...`, so one school's objects can
never collide with or be guessed from another's, and `key_belongs_to_tenant`
is checked before any read/delete: even if a storage_key column were
tampered with, the API refuses to fetch another tenant's object.
The random uuid in every filename means replacing an image never
overwrites the old object in place (no stale-cache or half-written reads).
"""

from uuid import UUID, uuid4

_EXTENSIONS = {
    "image/webp": "webp",
    "image/jpeg": "jpg",
    "image/png": "png",
    "application/pdf": "pdf",
}


def extension_for(content_type: str) -> str:
    try:
        return _EXTENSIONS[content_type]
    except KeyError:
        raise ValueError(f"unsupported content type for storage: {content_type}") from None


def student_photo_key(tenant_id: UUID, student_id: UUID) -> str:
    return f"tenants/{tenant_id}/students/{student_id}/photo-{uuid4()}.webp"


def staff_photo_key(tenant_id: UUID, staff_id: UUID) -> str:
    return f"tenants/{tenant_id}/staff/{staff_id}/photo-{uuid4()}.webp"


def payment_proof_key(tenant_id: UUID, submission_id: UUID, content_type: str) -> str:
    ext = extension_for(content_type)
    return f"tenants/{tenant_id}/payment-proofs/{submission_id}/proof-{uuid4()}.{ext}"


def background_key(tenant_id: UUID) -> str:
    return f"tenants/{tenant_id}/branding/background-{uuid4()}.webp"


def key_belongs_to_tenant(key: str, tenant_id: UUID) -> bool:
    """True only for a well-formed key inside this tenant's prefix."""
    if not key or key.startswith("/") or "\\" in key or ".." in key.split("/"):
        return False
    return key.startswith(f"tenants/{tenant_id}/") and len(key) > len(f"tenants/{tenant_id}/")
