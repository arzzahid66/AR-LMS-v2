"""Object storage for large user images (Cloudflare R2, S3-compatible).

Owner decision 2027-01-02: the school logo stays in the DB (`tenant_logo`,
small + needed for PDFs/icons); student photos, payment proofs and the
school background photo go to the private R2 bucket `ar-lms-images`.
Nothing in the bucket is public: bytes are only ever served through the
existing authorised API endpoints, which fetch from R2 server-side.

Layout:
- `keys`   tenant-scoped object keys + validation (isolation boundary)
- `sigv4`  AWS Signature V4 signing with stdlib hmac (no boto3: the
  Vercel bundle is already large, httpx is already a dependency)
- `client` the R2 client (put/get/delete) over httpx
- `service` env-driven wiring: configured storage or None (DB fallback)

Env (set by the owner in Vercel `ar-lms-api`, Production):
R2_ACCOUNT_ID, R2_BUCKET_NAME, R2_ENDPOINT, R2_ACCESS_KEY_ID,
R2_SECRET_ACCESS_KEY. All five or none: a partial set is treated as
not configured (logged by name only, never values) so local dev and
tests keep the DB fallback. Secrets are never logged.
"""

from app.core.storage.client import R2Storage, StorageError
from app.core.storage.keys import (
    background_key,
    key_belongs_to_tenant,
    payment_proof_key,
    staff_photo_key,
    student_photo_key,
)
from app.core.storage.service import (
    delete_object_best_effort,
    fetch_object,
    get_storage,
    put_object_or_none,
    storage_configured,
)

__all__ = [
    "R2Storage",
    "StorageError",
    "background_key",
    "delete_object_best_effort",
    "fetch_object",
    "get_storage",
    "key_belongs_to_tenant",
    "payment_proof_key",
    "put_object_or_none",
    "staff_photo_key",
    "storage_configured",
    "student_photo_key",
]
