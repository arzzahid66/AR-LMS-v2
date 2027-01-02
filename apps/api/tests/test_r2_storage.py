"""R2 object storage: SigV4 signing, tenant keys, mocked transport, fallback.

No network and no database: the R2 client runs against an httpx
MockTransport that behaves like a tiny private bucket.
"""

import hashlib
import io
from datetime import UTC, datetime
from uuid import uuid4

import httpx
import pytest
from PIL import Image

from app.core.config import get_settings
from app.core.storage import (
    StorageError,
    background_key,
    key_belongs_to_tenant,
    payment_proof_key,
    student_photo_key,
)
from app.core.storage.client import R2Storage
from app.core.storage.service import get_storage, put_object_or_none
from app.core.storage.sigv4 import sign_headers
from app.modules.students.photo import PhotoError, process_student_photo

NOW = datetime(2027, 1, 2, 12, 0, 0, tzinfo=UTC)
SECRET = "test-secret-value"  # noqa: S105 (fake test value)


def test_sign_headers_shape_and_payload_hash() -> None:
    headers = sign_headers(
        access_key="AKIDEXAMPLE",
        secret=SECRET,
        method="PUT",
        host="acct.r2.cloudflarestorage.com",
        path="/ar-lms-images/tenants/t/students/s/photo-x.webp",
        payload=b"hello",
        content_type="image/webp",
        now=NOW,
    )
    assert headers["x-amz-date"] == "20270102T120000Z"
    assert headers["x-amz-content-sha256"] == hashlib.sha256(b"hello").hexdigest()
    auth = headers["Authorization"]
    assert auth.startswith(
        "AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20270102/auto/s3/aws4_request, "
        "SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature="
    )
    assert SECRET not in auth
    # Deterministic for the same inputs, different for another key/secret.
    again = sign_headers(
        access_key="AKIDEXAMPLE",
        secret=SECRET,
        method="PUT",
        host="acct.r2.cloudflarestorage.com",
        path="/ar-lms-images/tenants/t/students/s/photo-x.webp",
        payload=b"hello",
        content_type="image/webp",
        now=NOW,
    )
    assert again == headers
    other = sign_headers(
        access_key="AKIDEXAMPLE",
        secret=SECRET,
        method="PUT",
        host="acct.r2.cloudflarestorage.com",
        path="/ar-lms-images/tenants/other/students/s/photo-x.webp",
        payload=b"hello",
        content_type="image/webp",
        now=NOW,
    )
    assert other["Authorization"] != auth


def test_keys_are_tenant_scoped_and_isolated() -> None:
    tenant, other, student, submission = uuid4(), uuid4(), uuid4(), uuid4()
    photo = student_photo_key(tenant, student)
    assert photo.startswith(f"tenants/{tenant}/students/{student}/photo-")
    assert photo.endswith(".webp")
    proof = payment_proof_key(tenant, submission, "application/pdf")
    assert proof.startswith(f"tenants/{tenant}/payment-proofs/{submission}/proof-")
    assert proof.endswith(".pdf")
    assert background_key(tenant).startswith(f"tenants/{tenant}/branding/background-")
    # Every replace mints a fresh key (no in-place overwrite).
    assert student_photo_key(tenant, student) != photo
    assert key_belongs_to_tenant(photo, tenant)
    assert not key_belongs_to_tenant(photo, other)
    assert not key_belongs_to_tenant(f"tenants/{tenant}/../{other}/x", tenant)
    assert not key_belongs_to_tenant(f"/tenants/{tenant}/x", tenant)
    assert not key_belongs_to_tenant("", tenant)


def _mock_bucket() -> tuple[R2Storage, dict[str, bytes], list[httpx.Request]]:
    objects: dict[str, bytes] = {}
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        assert request.headers["authorization"].startswith("AWS4-HMAC-SHA256 ")
        key = request.url.path
        if request.method == "PUT":
            objects[key] = request.content
            return httpx.Response(200)
        if request.method == "GET":
            if key not in objects:
                return httpx.Response(404, text="NoSuchKey")
            return httpx.Response(200, content=objects[key])
        if request.method == "DELETE":
            objects.pop(key, None)
            return httpx.Response(204)
        return httpx.Response(405)

    storage = R2Storage(
        account_id="acct",
        endpoint="https://acct.r2.cloudflarestorage.com",
        bucket="ar-lms-images",
        access_key_id="AKIDEXAMPLE",
        secret_access_key=SECRET,
        transport=httpx.MockTransport(handler),
    )
    return storage, objects, seen


@pytest.mark.anyio
async def test_put_get_delete_roundtrip_with_mocked_r2() -> None:
    storage, objects, seen = _mock_bucket()
    tenant, student = uuid4(), uuid4()
    key = student_photo_key(tenant, student)
    await storage.put(key, b"webp-bytes", "image/webp")
    assert list(objects) == [f"/ar-lms-images/{key}"]
    assert seen[0].headers["content-type"] == "image/webp"
    assert (
        await storage.get(
            key, max_bytes=100, expected_sha256=hashlib.sha256(b"webp-bytes").hexdigest()
        )
        == b"webp-bytes"
    )
    with pytest.raises(StorageError):
        await storage.get(key, max_bytes=3, expected_sha256="0" * 64)
    await storage.delete(key)
    assert objects == {}
    with pytest.raises(StorageError):
        await storage.get(key, max_bytes=100, expected_sha256="0" * 64)
    await storage.delete(key)  # idempotent


@pytest.mark.anyio
async def test_storage_errors_never_carry_the_secret() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(403, text=f"bad key {SECRET}")

    storage = R2Storage(
        account_id="acct",
        endpoint="https://acct.r2.cloudflarestorage.com/ar-lms-images",  # bucket suffix kept once
        bucket="ar-lms-images",
        access_key_id="AKIDEXAMPLE",
        secret_access_key=SECRET,
        transport=httpx.MockTransport(handler),
    )
    with pytest.raises(StorageError) as caught:
        await storage.put("tenants/t/x.webp", b"x", "image/webp")
    assert "403" in str(caught.value)
    assert SECRET not in str(caught.value)


def test_endpoint_must_match_account_host() -> None:
    for endpoint in (
        "http://acct.r2.cloudflarestorage.com",
        "https://other.r2.cloudflarestorage.com",
        "https://acct.r2.cloudflarestorage.com.evil.example",
        "https://evil.example",
        "https://user:pass@acct.r2.cloudflarestorage.com",
        "https://acct.r2.cloudflarestorage.com:8443",
        "https://acct.r2.cloudflarestorage.com/other-bucket",
    ):
        with pytest.raises(StorageError):
            R2Storage(
                account_id="acct",
                endpoint=endpoint,
                bucket="ar-lms-images",
                access_key_id="k",
                secret_access_key=SECRET,
            )


@pytest.mark.anyio
async def test_get_streams_with_cap_and_sha256() -> None:
    storage, _objects, _seen = _mock_bucket()
    key = "tenants/t/x.webp"
    await storage.put(key, b"hello world", "image/webp")
    good = hashlib.sha256(b"hello world").hexdigest()
    assert await storage.get(key, max_bytes=11, expected_sha256=good) == b"hello world"
    with pytest.raises(StorageError):  # corrupt / swapped object never served
        await storage.get(key, max_bytes=11, expected_sha256="0" * 64)
    with pytest.raises(StorageError):  # streamed cap, not read-then-check
        await storage.get(key, max_bytes=5, expected_sha256=good)


@pytest.mark.anyio
async def test_no_r2_env_means_db_fallback(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in (
        "R2_ACCOUNT_ID",
        "R2_BUCKET_NAME",
        "R2_ENDPOINT",
        "R2_ACCESS_KEY_ID",
        "R2_SECRET_ACCESS_KEY",
    ):
        monkeypatch.delenv(name, raising=False)
    get_settings.cache_clear()
    get_storage.cache_clear()
    try:
        assert get_storage() is None
        assert await put_object_or_none("tenants/t/x.webp", b"x", "image/webp") is None
        # A partial set is also not configured (never half-wired).
        monkeypatch.setenv("R2_BUCKET_NAME", "ar-lms-images")
        get_settings.cache_clear()
        get_storage.cache_clear()
        assert get_storage() is None
    finally:
        get_settings.cache_clear()
        get_storage.cache_clear()


def _jpeg(width: int, height: int) -> bytes:
    out = io.BytesIO()
    Image.new("RGB", (width, height), (40, 90, 160)).save(out, "JPEG")
    return out.getvalue()


def test_student_photo_is_compressed_to_webp() -> None:
    photo = process_student_photo(_jpeg(1200, 900))
    assert photo.content_type == "image/webp"
    with Image.open(io.BytesIO(photo.data)) as image:
        assert image.format == "WEBP"
        assert max(image.size) <= 512
    with pytest.raises(PhotoError):
        process_student_photo(b"not an image")
    with pytest.raises(PhotoError):
        process_student_photo(_jpeg(50, 50))


@pytest.mark.anyio
async def test_background_and_student_photo_go_to_r2_not_db(
    client: httpx.AsyncClient,
    owner_engine: object,
    two_schools: tuple[object, object],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """With R2 configured (mocked bucket): uploads land in R2, DB rows hold
    only the key, authorised endpoints serve the bytes, delete removes
    the object. The other school sees nothing."""
    from sqlalchemy import text
    from sqlalchemy.ext.asyncio import AsyncEngine

    from app.core.storage import service
    from tests.conftest import School, set_context

    assert isinstance(owner_engine, AsyncEngine)
    a, b = two_schools
    assert isinstance(a, School) and isinstance(b, School)
    storage, objects, _seen = _mock_bucket()
    monkeypatch.setattr(service, "get_storage", lambda: storage)
    from app.modules.students import photo as photo_module

    monkeypatch.setattr(photo_module, "get_storage", lambda: storage)

    # Background: R2 object + key-only row, served, then deleted everywhere.
    r = await client.put(
        "/api/v1/tenant/branding/background",
        headers={**a.headers(), "Content-Type": "image/jpeg"},
        content=_jpeg(800, 450),
    )
    assert r.status_code == 200, r.text
    assert len(objects) == 1
    (bg_path,) = objects
    assert f"/tenants/{a.id}/branding/background-" in bg_path
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id)
        row = (
            await conn.execute(text("SELECT data, storage_key, byte_size FROM tenant_background"))
        ).one()
    assert row.data is None and row.storage_key in bg_path and row.byte_size > 0
    got = await client.get("/api/v1/tenant/background", headers={"Host": a.host})
    assert got.status_code == 200 and got.headers["content-type"] == "image/webp"
    assert (
        await client.get("/api/v1/tenant/background", headers={"Host": b.host})
    ).status_code == 404
    r = await client.delete("/api/v1/tenant/branding/background", headers=a.headers())
    assert r.status_code == 200 and objects == {}

    # Student photo: create a student, upload, serve, remove.
    r = await client.post(
        "/api/v1/students",
        headers=a.headers(),
        json={
            "first_name": "Photo",
            "branch_id": str(a.branch_ids[0]),
            "guardians": [{"first_name": "Parent", "relation": "father"}],
        },
    )
    assert r.status_code == 201, r.text
    student_id = r.json()["id"]
    assert r.json()["has_photo"] is False
    r = await client.put(
        f"/api/v1/students/{student_id}/photo",
        headers={**a.headers(), "Content-Type": "image/jpeg"},
        content=_jpeg(600, 600),
    )
    assert r.status_code == 200, r.text
    assert r.json()["has_photo"] is True
    (photo_path,) = objects
    assert f"/tenants/{a.id}/students/{student_id}/photo-" in photo_path
    got = await client.get(f"/api/v1/students/{student_id}/photo", headers=a.headers())
    assert got.status_code == 200 and got.headers["content-type"] == "image/webp"
    assert "no-store" in got.headers["cache-control"]
    # Other school: the student (and photo) does not exist there.
    assert (
        await client.get(f"/api/v1/students/{student_id}/photo", headers=b.headers())
    ).status_code == 404
    detail = (await client.get(f"/api/v1/students/{student_id}", headers=a.headers())).json()
    assert detail["has_photo"] is True
    r = await client.delete(f"/api/v1/students/{student_id}/photo", headers=a.headers())
    assert r.status_code == 200 and r.json()["has_photo"] is False
    assert objects == {}
