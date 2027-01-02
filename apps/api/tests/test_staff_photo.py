"""Staff photo on R2 (0077): office manages, view/own reads, nobody else.

Mirrors the student photo rules: staff.manage in branch changes it
(own profile is read-only, so no self-service change), staff.view in
branch or the person themselves reads it, bytes proxy no-store, the
storage key never reaches the audit log, 503 when R2 is not set up.
"""

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.rbac import grant_role
from app.core.storage import service
from app.modules.students import staff_photo as staff_photo_module
from tests.conftest import TEST_USER_ID, School, set_context
from tests.test_r2_storage import _jpeg, _mock_bucket
from tests.test_staff_profile import _make, _role
from tests.test_students_api import S, _h, _user

pytestmark = pytest.mark.anyio


async def test_staff_photo_permissions_and_r2_roundtrip(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    a, b = two_schools
    login = await _user(owner_engine, a, "teacher", a.branch_ids[0])
    made = await _make(client, a, user_id=str(login))
    assert made["has_photo"] is False
    url = f"{S}/staff/{made['id']}/photo"
    jpeg = {"Content-Type": "image/jpeg"}

    # No R2 configured: plain 503, nothing saved.
    monkeypatch.setattr(staff_photo_module, "get_storage", lambda: None)
    r = await client.put(url, headers={**_h(a), **jpeg}, content=_jpeg(600, 600))
    assert r.status_code == 503, r.text

    storage, objects, _seen = _mock_bucket()
    monkeypatch.setattr(service, "get_storage", lambda: storage)
    monkeypatch.setattr(staff_photo_module, "get_storage", lambda: storage)

    # View-only and the person themselves cannot change it (read-only own profile).
    await _role(owner_engine, a, "staff_viewer", ["staff.view"])
    viewer = _h(a, await _user(owner_engine, a, "staff_viewer", a.branch_ids[0]))
    own = _h(a, login)
    for headers in (viewer, own):
        assert (
            await client.put(url, headers={**headers, **jpeg}, content=_jpeg(600, 600))
        ).status_code == 403
        assert (await client.delete(url, headers=headers)).status_code == 403
    assert objects == {}

    # Office upload: R2 object under the tenant staff prefix, key-only row.
    r = await client.put(url, headers={**_h(a), **jpeg}, content=_jpeg(900, 700))
    assert r.status_code == 200 and r.json()["has_photo"] is True, r.text
    (path,) = objects
    assert f"/tenants/{a.id}/staff/{made['id']}/photo-" in path
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id)
        row = (
            await conn.execute(
                text("SELECT photo_storage_key, photo_content_type FROM staff WHERE id = :id"),
                {"id": made["id"]},
            )
        ).one()
        audit = (
            await conn.execute(
                text("SELECT before, after FROM audit_log WHERE table_name = 'staff'")
            )
        ).all()
    assert row.photo_storage_key in path and row.photo_content_type == "image/webp"
    # 0077 must not drop 0074's login-key redaction: contact PII, its
    # generated keys and the photo key never reach a staff audit row
    # (keys absent, and no dummy contact value in either side).
    redacted = ("cnic", "phone", "email", "address", "email_key", "phone_key", "photo_storage_key")
    secrets = ("nadia@example.com", "0300-1112223", "03001112223", "35202-1234567-1", "tenants/")
    assert audit
    for entry in audit:
        for side in (entry.before, entry.after):
            if side is None:
                continue
            for key in redacted:
                assert key not in side, key
            for secret in secrets:
                assert secret not in str(side), secret

    # has_photo on list, profile and own profile.
    items = (await client.get(f"{S}/staff", headers=_h(a))).json()["items"]
    assert [i["has_photo"] for i in items if i["id"] == made["id"]] == [True]
    assert (await client.get(f"{S}/staff/{made['id']}", headers=_h(a))).json()["has_photo"]
    assert (await client.get(f"{S}/staff/me", headers=own)).json()["has_photo"]

    # Reads: admin, branch viewer, and the person themselves.
    for headers in (_h(a), viewer, own):
        got = await client.get(url, headers=headers)
        assert got.status_code == 200 and got.headers["content-type"] == "image/webp"
        assert "no-store" in got.headers["cache-control"]
    # Wrong branch viewer: 404. Other school: 404. Unlinked/parent: 403.
    other_branch = _h(a, await _user(owner_engine, a, "staff_viewer", a.branch_ids[1]))
    assert (await client.get(url, headers=other_branch)).status_code == 404
    assert (await client.get(url, headers=_h(b))).status_code == 404
    unlinked = _h(a, await _user(owner_engine, a, "teacher", a.branch_ids[0]))
    assert (await client.get(url, headers=unlinked)).status_code == 403
    parent = _h(a, await _user(owner_engine, a, "parent"))
    assert (await client.get(url, headers=parent)).status_code == 403
    # Own record beats a staff.view held only in another branch: the
    # person still reads their own photo, but nobody else's in branch 0.
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await grant_role(conn, login, "staff_viewer", a.branch_ids[1])
    assert (await client.get(url, headers=own)).status_code == 200
    colleague = await _make(client, a, name="Colleague")
    assert (await client.get(f"{S}/staff/{colleague['id']}/photo", headers=own)).status_code == 404

    # Replace deletes the old object; remove clears row + object.
    r = await client.put(url, headers={**_h(a), **jpeg}, content=_jpeg(500, 500))
    assert r.status_code == 200 and len(objects) == 1 and path not in objects
    r = await client.delete(url, headers=_h(a))
    assert r.status_code == 200 and r.json()["has_photo"] is False and objects == {}
    assert (await client.get(url, headers=_h(a))).status_code == 404
