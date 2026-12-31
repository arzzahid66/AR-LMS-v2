"""Office push on a new admission inquiry (Phase 3 follow-up).

A real public inquiry queues one generic Web Push per eligible office
login (school-wide website.view, the inbox authZ) and the worker sends
school name + "new admission inquiry" — never parent PII. Honeypot
queues nothing; flag/module off, permission revoked, or the inquiry
already worked all drop at send; bursts coalesce per recipient.
"""

import json
from datetime import timedelta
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
from app.modules.website.notifications import BODY, deliver_all
from tests.conftest import TEST_USER_ID, School, set_context
from tests.test_attendance_alerts import FakePush, Phone, fake, vapid_key  # noqa: F401
from tests.test_attendance_api import _flags_on
from tests.test_website import _inquiry, _module_on

pytestmark = pytest.mark.anyio

T = "/api/v1/website"
S = "/api/v1/staff/alerts"
_HASH = hash_password("inquiry-push-test-pass-2026")


async def _user(
    owner: AsyncEngine, school: School, role_key: str, branch: UUID | None = None
) -> tuple[UUID, dict[str, str]]:
    uid = uuid4()
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        await conn.execute(
            text("INSERT INTO users (id, username, password_hash) VALUES (:id, :u, :h)"),
            {"id": uid, "u": f"{role_key}-{uid.hex[:8]}", "h": _HASH},
        )
        await grant_role(conn, uid, role_key, branch)
    token, _ = create_access_token(uid, school.id, 0)
    return uid, {"Host": school.host, "Authorization": f"Bearer {token}"}


async def _open_admissions(client: httpx.AsyncClient, school: School) -> None:
    r = await client.put(f"{T}/settings", headers=school.headers(), json={"admissions_open": True})
    assert r.status_code == 200, r.text


async def _queue(owner: AsyncEngine, school: School) -> list[tuple[UUID, str]]:
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        rows = (
            await conn.execute(
                text(
                    "SELECT recipient_user_id, state FROM admission_inquiry_notifications"
                    " ORDER BY created_at, recipient_user_id"
                )
            )
        ).all()
    return [(r.recipient_user_id, r.state) for r in rows]


def _clear_limiters() -> None:
    for limiter in (
        public_module.IP_LIMITER,
        public_module.PHONE_LIMITER,
        public_module.SCHOOL_LIMITER,
    ):
        limiter.clear()


async def test_inquiry_rings_eligible_office_only_with_generic_payload(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    app_engine: AsyncEngine,
    two_schools: tuple[School, School],
    fake: FakePush,  # noqa: F811 (fixture)
    vapid_key: Any,  # noqa: F811 (fixture)
) -> None:
    school, other = two_schools
    _clear_limiters()
    principal_id, principal = await _user(owner_engine, school, "principal")
    _, branch_principal = await _user(
        owner_engine, school, "principal", branch=school.branch_ids[0]
    )
    _, teacher = await _user(owner_engine, school, "teacher")
    _, accountant = await _user(owner_engine, school, "accountant")
    admin_phone, principal_phone = Phone.new(), Phone.new()

    await _module_on(owner_engine, school)
    await _module_on(owner_engine, other)
    async with (
        _flags_on(owner_engine, school, "school_website"),
        _flags_on(owner_engine, other, "school_website"),
    ):
        await _open_admissions(client, school)
        # Website pair only (no attendance/live/chat): office logins with
        # no staff record can subscribe. A branch principal may also use
        # the surface (leave decider, 0067) but the inquiry sender below
        # still never rings them; teacher/accountant cannot use it.
        for headers, phone in (
            (school.headers(), admin_phone),
            (principal, principal_phone),
        ):
            r = await client.get(S, headers=headers)
            assert r.status_code == 200 and r.json()["enabled"] is True, r.text
            r = await client.put(f"{S}/phone", headers=headers, json=phone.body())
            assert r.status_code == 200 and r.json() == {"phones": 1}, r.text
        assert (await client.get(S, headers=branch_principal)).status_code == 200
        for headers in (teacher, accountant):
            assert (await client.get(S, headers=headers)).status_code == 403
            r = await client.put(f"{S}/phone", headers=headers, json=Phone.new().body())
            assert r.status_code == 403

        # Honeypot: fake success, no inquiry, no queue row.
        r = await client.post(
            f"{T}/public/inquiries",
            headers={"Host": school.host},
            json=_inquiry(website_url="https://spam.example"),
        )
        assert r.status_code == 201
        assert await _queue(owner_engine, school) == []

        # Real inquiry: one row each for admin + school-wide principal.
        r = await client.post(
            f"{T}/public/inquiries", headers={"Host": school.host}, json=_inquiry()
        )
        assert r.status_code == 201, r.text
        queued = await _queue(owner_engine, school)
        assert sorted(uid for uid, _ in queued) == sorted([school.user_id, principal_id])
        assert all(state == "pending" for _, state in queued)
        # Cross-school: the other school's queue stays empty (RLS).
        assert await _queue(owner_engine, other) == []

        out = await deliver_all(app_engine, fake.transport())
        assert out["errors"] == 0 and out["sent"] == 2
        for phone in (admin_phone, principal_phone):
            [got] = phone.received(fake)
            assert got["title"] == f"School {school.slug}"
            assert got["body"] == BODY
            assert got["url"] == "/admin/website"
            blob = json.dumps(got)
            for pii in ("Fatima Bibi", "03001234567", "Grade 5", "fee details"):
                assert pii not in blob
        assert all(state == "sent" for _, state in await _queue(owner_engine, school))


async def test_send_time_drops_flag_off_revoked_and_already_worked(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    app_engine: AsyncEngine,
    two_schools: tuple[School, School],
    fake: FakePush,  # noqa: F811 (fixture)
    vapid_key: Any,  # noqa: F811 (fixture)
) -> None:
    school, _ = two_schools
    _clear_limiters()
    principal_id, principal = await _user(owner_engine, school, "principal")
    admin_phone, principal_phone = Phone.new(), Phone.new()
    await _module_on(owner_engine, school)
    async with _flags_on(owner_engine, school, "school_website"):
        await _open_admissions(client, school)
        for headers, phone in ((school.headers(), admin_phone), (principal, principal_phone)):
            r = await client.put(f"{S}/phone", headers=headers, json=phone.body())
            assert r.status_code == 200, r.text

        # Flag switched off between queue and send: both rows drop.
        r = await client.post(
            f"{T}/public/inquiries", headers={"Host": school.host}, json=_inquiry()
        )
        assert r.status_code == 201
        async with owner_engine.begin() as conn:
            await set_context(conn, None, TEST_USER_ID)
            await conn.execute(
                text("UPDATE feature_flags SET stage = 'off' WHERE key = 'school_website'")
            )
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 0 and admin_phone.received(fake) == []
        assert all(state == "skipped" for _, state in await _queue(owner_engine, school))
        async with owner_engine.begin() as conn:
            await set_context(conn, None, TEST_USER_ID)
            await conn.execute(
                text("UPDATE feature_flags SET stage = 'pilot' WHERE key = 'school_website'")
            )
        # Permission revoked between queue and send: principal drops,
        # admin still rings. The revoked login can still see/remove its
        # own phone (never stranded) but cannot subscribe a new one.
        r = await client.post(
            f"{T}/public/inquiries",
            headers={"Host": school.host},
            json=_inquiry(phone="0300 7654321"),
        )
        assert r.status_code == 201
        async with owner_engine.begin() as conn:
            await set_context(conn, school.id, TEST_USER_ID)
            await conn.execute(
                text("DELETE FROM user_roles WHERE user_id = :u"), {"u": principal_id}
            )
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 1
        assert len(admin_phone.received(fake)) == 1
        assert principal_phone.received(fake) == []
        states = dict(await _queue(owner_engine, school))
        # Latest row per recipient wins the dict; principal's is skipped.
        assert states[principal_id] == "skipped" and states[school.user_id] == "sent"
        r = await client.get(S, headers=principal)
        assert r.status_code == 200 and r.json()["phones"] == 1
        assert r.json()["enabled"] is False
        r = await client.put(f"{S}/phone", headers=principal, json=Phone.new().body())
        assert r.status_code == 403
        r = await client.post(
            f"{S}/phone/off", headers=principal, json={"endpoint": principal_phone.endpoint}
        )
        assert r.status_code == 204

        # Already worked before the worker runs: no ring for old news.
        r = await client.post(
            f"{T}/public/inquiries",
            headers={"Host": school.host},
            json=_inquiry(phone="0300 1112223"),
        )
        assert r.status_code == 201
        inbox = (await client.get(f"{T}/inquiries?status=new", headers=school.headers())).json()
        newest = inbox["items"][0]
        r = await client.patch(
            f"{T}/inquiries/{newest['id']}",
            headers=school.headers(),
            json={"status": "contacted"},
        )
        assert r.status_code == 200
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 0
        assert len(admin_phone.received(fake)) == 1  # unchanged


async def test_burst_coalesces_and_lifetime_cap_holds(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    app_engine: AsyncEngine,
    two_schools: tuple[School, School],
    fake: FakePush,  # noqa: F811 (fixture)
    vapid_key: Any,  # noqa: F811 (fixture)
) -> None:
    school, _ = two_schools
    _clear_limiters()
    admin_phone = Phone.new()
    await _module_on(owner_engine, school)
    async with _flags_on(owner_engine, school, "school_website"):
        await _open_admissions(client, school)
        r = await client.put(f"{S}/phone", headers=school.headers(), json=admin_phone.body())
        assert r.status_code == 200, r.text
        # Three inquiries in a burst: admin has one pending row (the
        # newest), the older two superseded — one ring, not three.
        for i in range(3):
            r = await client.post(
                f"{T}/public/inquiries",
                headers={"Host": school.host},
                json=_inquiry(phone=f"0300 555000{i}"),
            )
            assert r.status_code == 201, r.text
        mine = [state for uid, state in await _queue(owner_engine, school) if uid == school.user_id]
        assert sorted(mine) == ["pending", "skipped", "skipped"]
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 1 and len(admin_phone.received(fake)) == 1

        # Lifetime cap: a row that already attempted MAX_SENDS sends
        # fails closed instead of ringing again.
        r = await client.post(
            f"{T}/public/inquiries",
            headers={"Host": school.host},
            json=_inquiry(phone="0300 5559999"),
        )
        assert r.status_code == 201
        async with owner_engine.begin() as conn:
            await set_context(conn, school.id, TEST_USER_ID)
            await conn.execute(
                text(
                    "UPDATE admission_inquiry_notifications SET send_count = 3"
                    " WHERE state = 'pending'"
                )
            )
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 0 and len(admin_phone.received(fake)) == 1
        mine = [state for uid, state in await _queue(owner_engine, school) if uid == school.user_id]
        assert "failed" in mine and "pending" not in mine


async def _queue_detail(owner: AsyncEngine, school: School) -> list[Any]:
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        return list(
            (
                await conn.execute(
                    text(
                        "SELECT inquiry_id, state, due_at, sent_at"
                        " FROM admission_inquiry_notifications ORDER BY created_at, id"
                    )
                )
            ).all()
        )


async def test_spaced_inquiries_ring_at_most_once_per_recipient_per_10_minutes(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    app_engine: AsyncEngine,
    two_schools: tuple[School, School],
    fake: FakePush,  # noqa: F811 (fixture)
    vapid_key: Any,  # noqa: F811 (fixture)
) -> None:
    """Security send-back: burst coalescing alone let spaced fake
    inquiries ring every worker run. The claim-time cap delays the
    newest inquiry as pending until 10 minutes after the last ring
    (sent_at, then an in-flight claim), then it rings — the inquiry
    rows themselves are never lost."""
    school, _ = two_schools
    _clear_limiters()
    admin_phone = Phone.new()
    await _module_on(owner_engine, school)
    async with _flags_on(owner_engine, school, "school_website"):
        await _open_admissions(client, school)
        r = await client.put(f"{S}/phone", headers=school.headers(), json=admin_phone.body())
        assert r.status_code == 200, r.text

        async def inquire(phone: str) -> None:
            r = await client.post(
                f"{T}/public/inquiries", headers={"Host": school.host}, json=_inquiry(phone=phone)
            )
            assert r.status_code == 201, r.text

        # First inquiry rings.
        await inquire("0300 5551000")
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 1 and len(admin_phone.received(fake)) == 1
        [first] = await _queue_detail(owner_engine, school)
        assert first.state == "sent" and first.sent_at is not None

        # Spaced second inquiry (worker already ran, so no burst to
        # coalesce): no ring, newest row pending due at sent_at+10m.
        await inquire("0300 5551001")
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 0 and len(admin_phone.received(fake)) == 1
        rows = await _queue_detail(owner_engine, school)
        assert [row.state for row in rows] == ["sent", "pending"]
        assert rows[1].due_at == first.sent_at + timedelta(minutes=10)

        # Third inquiry inside the window coalesces onto the newest:
        # still one pending row, due time not pushed out by the flood.
        await inquire("0300 5551002")
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 0 and len(admin_phone.received(fake)) == 1
        rows = await _queue_detail(owner_engine, school)
        assert [row.state for row in rows] == ["sent", "skipped", "pending"]
        assert rows[2].due_at == first.sent_at + timedelta(minutes=10)
        # Inquiry rows themselves are all still in the inbox.
        inbox = (await client.get(f"{T}/inquiries?status=new", headers=school.headers())).json()
        assert len(inbox["items"]) == 3

        # Simulate the window passing: the delayed newest rings.
        async with owner_engine.begin() as conn:
            await set_context(conn, school.id, TEST_USER_ID)
            await conn.execute(
                text(
                    "UPDATE admission_inquiry_notifications"
                    " SET sent_at = now() - make_interval(mins => 11) WHERE state = 'sent'"
                )
            )
            await conn.execute(
                text(
                    "UPDATE admission_inquiry_notifications SET due_at = now()"
                    " WHERE state = 'pending'"
                )
            )
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 1 and len(admin_phone.received(fake)) == 2

        # An in-flight claim anchors the cap too: with every sent_at
        # aged out, a row claimed a minute ago (lease 5m) still
        # delays the next inquiry to claim time + 10m.
        await inquire("0300 5551003")
        async with owner_engine.begin() as conn:
            await set_context(conn, school.id, TEST_USER_ID)
            await conn.execute(
                text(
                    "UPDATE admission_inquiry_notifications"
                    " SET sent_at = now() - make_interval(mins => 11) WHERE state = 'sent'"
                )
            )
            # The coalesced second row stands in for a ring claimed
            # 1 minute ago by another worker instance, not yet sent.
            await conn.execute(
                text(
                    "UPDATE admission_inquiry_notifications SET state = 'pending',"
                    " claim = :claim, claimed_until = now() + make_interval(mins => 4),"
                    " due_at = now() WHERE inquiry_id = :iid"
                ),
                {"claim": uuid4(), "iid": rows[1].inquiry_id},
            )
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 0 and len(admin_phone.received(fake)) == 2
        rows = await _queue_detail(owner_engine, school)
        pending = [row for row in rows if row.state == "pending"]
        assert len(pending) == 2  # the claimed row + the delayed newest
        delayed = max(pending, key=lambda row: row.due_at)
        # Claimed 1m ago, so due ~9m from now, not immediately.
        async with owner_engine.begin() as conn:
            await set_context(conn, school.id, TEST_USER_ID)
            db_now = (await conn.execute(text("SELECT now()"))).scalar_one()
        assert db_now + timedelta(minutes=8) < delayed.due_at
        assert delayed.due_at < db_now + timedelta(minutes=10)

        # Claim window passes (lease long expired): the newest
        # inquiry rings once; the stale claimed older row coalesces.
        async with owner_engine.begin() as conn:
            await set_context(conn, school.id, TEST_USER_ID)
            await conn.execute(
                text(
                    "UPDATE admission_inquiry_notifications"
                    " SET claimed_until = now() - make_interval(mins => 6), due_at = now()"
                    " WHERE claim IS NOT NULL"
                )
            )
            await conn.execute(
                text(
                    "UPDATE admission_inquiry_notifications SET due_at = now()"
                    " WHERE state = 'pending'"
                )
            )
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 1 and len(admin_phone.received(fake)) == 3
        rows = await _queue_detail(owner_engine, school)
        assert [row.state for row in rows].count("pending") == 0
