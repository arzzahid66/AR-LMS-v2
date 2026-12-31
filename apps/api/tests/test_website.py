"""Phase 3 school website + online admissions v1.

Public page on the school's own host (its branding, office text,
admissions window), no-account inquiry form (honeypot, rate limits,
consent), office inbox (new/contacted/converted/rejected + note;
converting creates no student row).
"""

from datetime import date, timedelta
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.passwords import hash_password
from app.core.rbac import grant_role
from app.core.tokens import create_access_token
from app.modules.website import public as public_module
from app.modules.website.common import WebsiteSettingsIn, admissions_open_now, normalize_phone
from tests.conftest import TEST_USER_ID, School, set_context
from tests.test_attendance_api import _flags_on

pytestmark = pytest.mark.anyio

T = "/api/v1/website"
_HASH = hash_password("website-test-pass-2026")


def test_phone_and_window_rules() -> None:
    assert normalize_phone("+92 348-735 6993") == "+923487356993"
    assert normalize_phone("0300 1234567") == "03001234567"
    for bad in ("123", "call-me", "+92-348-ABC", ""):
        with pytest.raises(ValueError):
            normalize_phone(bad)
    today = date(2026, 12, 28)
    assert not admissions_open_now(WebsiteSettingsIn(), today)  # closed by default
    assert admissions_open_now(WebsiteSettingsIn(admissions_open=True), today)
    assert not admissions_open_now(
        WebsiteSettingsIn(admissions_open=True, admissions_opens_on=today + timedelta(days=1)),
        today,
    )
    assert not admissions_open_now(
        WebsiteSettingsIn(admissions_open=True, admissions_closes_on=today - timedelta(days=1)),
        today,
    )
    assert admissions_open_now(
        WebsiteSettingsIn(
            admissions_open=True,
            admissions_opens_on=today,
            admissions_closes_on=today,
        ),
        today,
    )
    with pytest.raises(ValueError):
        WebsiteSettingsIn(admissions_opens_on=today, admissions_closes_on=today - timedelta(days=1))


async def _user_with(
    owner: AsyncEngine, school: School, role_key: str, branch: UUID | None = None
) -> dict[str, str]:
    uid = uuid4()
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        await conn.execute(
            text("INSERT INTO users (id, username, password_hash) VALUES (:id, :u, :h)"),
            {"id": uid, "u": f"{role_key}-{uid.hex[:8]}", "h": _HASH},
        )
        await grant_role(conn, uid, role_key, branch)
    token, _ = create_access_token(uid, school.id, 0)
    return {"Host": school.host, "Authorization": f"Bearer {token}"}


async def _module_on(owner: AsyncEngine, school: School) -> None:
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        await conn.execute(
            text(
                "INSERT INTO tenant_modules (tenant_id, module_key, enabled)"
                " VALUES (:t, 'website', true)"
                " ON CONFLICT (tenant_id, module_key) DO UPDATE SET enabled = true"
            ),
            {"t": school.id},
        )


def _inquiry(**over: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "parent_name": "Fatima Bibi",
        "phone": "0300 1234567",
        "child_class": "Grade 5",
        "message": "Please share the fee details.",
        "consent": True,
    }
    body.update(over)
    return body


async def test_public_page_inquiry_and_office_inbox(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
) -> None:
    school, other = two_schools
    admin = school.headers()
    public_host = {"Host": school.host}
    for limiter in (
        public_module.IP_LIMITER,
        public_module.PHONE_LIMITER,
        public_module.SCHOOL_LIMITER,
    ):
        limiter.clear()

    # Module + flag off: public and office routes all refuse.
    assert (await client.get(f"{T}/public", headers=public_host)).status_code == 403
    assert (
        await client.post(f"{T}/public/inquiries", headers=public_host, json=_inquiry())
    ).status_code == 403
    assert (await client.get(f"{T}/settings", headers=admin)).status_code == 403

    await _module_on(owner_engine, school)
    async with _flags_on(owner_engine, school, "school_website"):
        # Defaults: school's own name/colours, admissions closed, no text yet.
        r = await client.get(f"{T}/public", headers=public_host)
        assert r.status_code == 200, r.text
        assert r.headers.get("cache-control") == "no-store"
        page = r.json()
        assert page["school_name"] == f"School {school.slug}"
        assert page["primary_color"] == "#123456"  # tenant branding, not platform
        assert page["headline"] is None and page["admissions_open"] is False
        # Closed admissions refuse the form plainly (409), nothing stored.
        r = await client.post(f"{T}/public/inquiries", headers=public_host, json=_inquiry())
        assert r.status_code == 409 and "closed" in r.json()["detail"]

        # Office edits the page and opens admissions.
        r = await client.put(
            f"{T}/settings",
            headers=admin,
            json={
                "headline": "Admissions open for 2027",
                "about": "A caring school in Faisalabad.",
                "admissions_open": True,
                "contact_phone": "041 1234567",
                "contact_email": "Office@Example.PK",
                "contact_address": "Main Road",
            },
        )
        assert r.status_code == 200, r.text
        assert r.json()["admissions_open_now"] is True
        assert r.json()["contact_phone"] == "0411234567"
        assert r.json()["contact_email"] == "office@example.pk"
        page = (await client.get(f"{T}/public", headers=public_host)).json()
        assert page["headline"] == "Admissions open for 2027"
        assert page["admissions_open"] is True

        # Consent is required; a bad phone is a plain 422.
        assert (
            await client.post(
                f"{T}/public/inquiries", headers=public_host, json=_inquiry(consent=False)
            )
        ).status_code == 422
        assert (
            await client.post(
                f"{T}/public/inquiries", headers=public_host, json=_inquiry(phone="abc")
            )
        ).status_code == 422

        # Honeypot: same success answer, no row.
        r = await client.post(
            f"{T}/public/inquiries",
            headers=public_host,
            json=_inquiry(website_url="https://spam.example"),
        )
        assert r.status_code == 201 and r.json() == {"received": True}
        inbox = (await client.get(f"{T}/inquiries", headers=admin)).json()
        assert inbox["items"] == [] and inbox["counts"]["new"] == 0

        # A real inquiry lands in the inbox, phone normalised.
        r = await client.post(f"{T}/public/inquiries", headers=public_host, json=_inquiry())
        assert r.status_code == 201, r.text
        inbox = (await client.get(f"{T}/inquiries", headers=admin)).json()
        assert inbox["counts"] == {"new": 1, "contacted": 0, "converted": 0, "rejected": 0}
        item = inbox["items"][0]
        assert item["parent_name"] == "Fatima Bibi" and item["phone"] == "03001234567"
        assert item["child_class"] == "Grade 5" and item["status"] == "new"
        assert item["consent_at"] is not None

        # Office workflow: contacted with a note, then converted. No student
        # row is created by converting (inquiry-only v1).
        r = await client.patch(
            f"{T}/inquiries/{item['id']}",
            headers=admin,
            json={"status": "contacted", "office_note": "Called, visit on Monday."},
        )
        assert r.status_code == 200 and r.json()["status"] == "contacted"
        r = await client.patch(
            f"{T}/inquiries/{item['id']}",
            headers=admin,
            json={"status": "converted", "office_note": "Admitted via Students, Grade 5-A."},
        )
        assert r.status_code == 200 and r.json()["status"] == "converted"
        async with owner_engine.begin() as conn:
            await set_context(conn, school.id, TEST_USER_ID)
            students = (await conn.execute(text("SELECT count(*) FROM students"))).scalar_one()
            assert students == 0
            # Parent PII never reaches audit_log (redacted trigger).
            audit = (
                await conn.execute(
                    text(
                        "SELECT coalesce(string_agg(coalesce(before::text,'') ||"
                        " coalesce(after::text,''), ' '), '') FROM audit_log"
                        " WHERE table_name IN ('admission_inquiries',"
                        " 'school_website_settings')"
                    )
                )
            ).scalar_one()
            for secret in ("Fatima Bibi", "03001234567", "fee details", "0411234567"):
                assert secret not in audit

        # Status filter + another school sees nothing (RLS isolation).
        inbox = (await client.get(f"{T}/inquiries?status=new", headers=admin)).json()
        assert inbox["items"] == [] and inbox["counts"]["converted"] == 1
        await _module_on(owner_engine, other)
        async with _flags_on(owner_engine, other, "school_website"):
            other_inbox = (await client.get(f"{T}/inquiries", headers=other.headers())).json()
            assert other_inbox["items"] == []
            assert (
                await client.patch(
                    f"{T}/inquiries/{item['id']}",
                    headers=other.headers(),
                    json={"status": "rejected"},
                )
            ).status_code == 404
            other_page = (await client.get(f"{T}/public", headers={"Host": other.host})).json()
            assert other_page["headline"] is None  # never the first school's text

        # Teacher/accountant hold no website permission; a branch-scoped
        # principal is refused too (school-wide only).
        for role in ("teacher", "accountant"):
            headers = await _user_with(owner_engine, school, role)
            assert (await client.get(f"{T}/inquiries", headers=headers)).status_code == 403
            assert (await client.get(f"{T}/settings", headers=headers)).status_code == 403
        branch_principal = await _user_with(
            owner_engine, school, "principal", branch=school.branch_ids[0]
        )
        assert (await client.get(f"{T}/inquiries", headers=branch_principal)).status_code == 403
        principal = await _user_with(owner_engine, school, "principal")
        assert (await client.get(f"{T}/inquiries", headers=principal)).status_code == 200

        # Rate limit: the same phone may send 3 accepted inquiries a day
        # (closed/honeypot attempts above did not burn the quota); 4th is 429.
        public_module.IP_LIMITER.clear()
        public_module.SCHOOL_LIMITER.clear()
        for _ in range(2):  # one already sent above
            r = await client.post(f"{T}/public/inquiries", headers=public_host, json=_inquiry())
            assert r.status_code == 201, r.text
        r = await client.post(f"{T}/public/inquiries", headers=public_host, json=_inquiry())
        assert r.status_code == 429 and r.headers.get("retry-after")


async def test_inquiry_phone_masked_for_website_view_only(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
) -> None:
    school, _other = two_schools
    admin = school.headers()
    await _module_on(owner_engine, school)
    async with _flags_on(owner_engine, school, "school_website"):
        r = await client.put(f"{T}/settings", headers=admin, json={"admissions_open": True})
        assert r.status_code == 200, r.text
        for limiter in (
            public_module.IP_LIMITER,
            public_module.PHONE_LIMITER,
            public_module.SCHOOL_LIMITER,
        ):
            limiter.clear()
        r = await client.post(
            f"{T}/public/inquiries", headers={"Host": school.host}, json=_inquiry()
        )
        assert r.status_code == 201, r.text
        # website.view-only role; plus a caller whose website.manage is
        # branch-scoped only (cannot work the inbox, so still masked).
        async with owner_engine.begin() as conn:
            await set_context(conn, school.id, TEST_USER_ID)
            for key, perms in (
                ("site_viewer", ["website.view"]),
                ("site_manager", ["website.view", "website.manage"]),
            ):
                role = (
                    await conn.execute(
                        text("INSERT INTO roles (key, name) VALUES (:k, :k) RETURNING id"),
                        {"k": key},
                    )
                ).scalar_one()
                for perm in perms:
                    await conn.execute(
                        text(
                            "INSERT INTO role_permissions (role_id, permission_key) VALUES (:r, :p)"
                        ),
                        {"r": role, "p": perm},
                    )
            branch_uid = uuid4()
            await conn.execute(
                text("INSERT INTO users (id, username, password_hash) VALUES (:id, :u, :h)"),
                {"id": branch_uid, "u": f"branch-mgr-{branch_uid.hex[:8]}", "h": _HASH},
            )
            await grant_role(conn, branch_uid, "site_viewer")
            await grant_role(conn, branch_uid, "site_manager", school.branch_ids[0])
        token, _ = create_access_token(branch_uid, school.id, 0)
        branch_manager = {"Host": school.host, "Authorization": f"Bearer {token}"}
        viewer = await _user_with(owner_engine, school, "site_viewer")
        for headers in (viewer, branch_manager):
            inbox = (await client.get(f"{T}/inquiries", headers=headers)).json()
            assert inbox["items"][0]["phone"] == "********567"
            assert inbox["counts"]["new"] == 1
        # School-wide website.manage (admin) stays whole, inbox and PATCH.
        inbox = (await client.get(f"{T}/inquiries", headers=admin)).json()
        assert inbox["items"][0]["phone"] == "03001234567"
        r = await client.patch(
            f"{T}/inquiries/{inbox['items'][0]['id']}",
            headers=admin,
            json={"status": "contacted"},
        )
        assert r.status_code == 200 and r.json()["phone"] == "03001234567"
        # View-only cannot decide an inquiry either.
        r = await client.patch(
            f"{T}/inquiries/{inbox['items'][0]['id']}",
            headers=viewer,
            json={"status": "rejected"},
        )
        assert r.status_code == 403
