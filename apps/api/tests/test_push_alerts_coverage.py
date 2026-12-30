"""Push-alerts coverage: every push feature opens the subscribe surface.

Regression for the two residuals of the teacher-push-alerts slice: parents
at a live-classes-only (or chat-only) school had no way to turn phone
alerts on (the parent surface was gated by the attendance pair alone, so
live reminders ended `no_phone`), and chat-only staff could not subscribe
for chat push. Both surfaces now share `push.PUSH_FEATURES`; the mute
stays attendance-specific, and status/unsubscribe stay reachable with
every feature off so no phone is stranded.
"""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.modules.chat.notifications import deliver_all as chat_deliver_all
from app.modules.lms.reminders import deliver_all as reminder_deliver_all
from tests.conftest import TEST_USER_ID, School, set_context
from tests.test_attendance_alerts import FakePush, Phone, clear_keys, fake, vapid_key  # noqa: F401
from tests.test_chat import _quiet_off, _send_parent, _start
from tests.test_chat import _world as _chat_world
from tests.test_lms_live import L, _body, _world
from tests.test_staff_alerts import _module

pytestmark = pytest.mark.anyio

P = "/api/v1/parent/alerts"
S = "/api/v1/staff/alerts"
PAIRS = (
    ("attendance", "attendance_alerts"),
    ("lms", "lms_live_classes"),
    ("chat", "teacher_parent_chat"),
)


@asynccontextmanager
async def _flags(owner: AsyncEngine, school: School, *keys: str) -> AsyncIterator[None]:
    """Pilot flags on for this school only; tenant rows removed afterwards
    (unlike _flags_on) so one test can walk several flag combinations."""
    async with owner.begin() as conn:
        await set_context(conn, None, TEST_USER_ID)
        rows = await conn.execute(
            text("SELECT key, stage FROM feature_flags WHERE key = ANY(:k)"), {"k": list(keys)}
        )
        before = {r.key: r.stage for r in rows}
        assert set(before) == set(keys)
        for key in keys:
            await conn.execute(
                text("UPDATE feature_flags SET stage = 'pilot' WHERE key = :k"), {"k": key}
            )
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        for key in keys:
            await conn.execute(
                text(
                    "INSERT INTO feature_flag_tenants (tenant_id, flag_key) VALUES (:t, :k)"
                    " ON CONFLICT DO NOTHING"
                ),
                {"t": school.id, "k": key},
            )
    try:
        yield
    finally:
        async with owner.begin() as conn:
            await set_context(conn, school.id, TEST_USER_ID)
            await conn.execute(
                text("DELETE FROM feature_flag_tenants WHERE flag_key = ANY(:k)"),
                {"k": list(keys)},
            )
        async with owner.begin() as conn:
            await set_context(conn, None, TEST_USER_ID)
            for key, stage in before.items():
                await conn.execute(
                    text("UPDATE feature_flags SET stage = :s WHERE key = :k"),
                    {"s": stage, "k": key},
                )


async def test_parent_each_pair_opens_subscribe_mute_stays_attendance(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    vapid_key: Any,  # noqa: F811 (fixture)
) -> None:
    school, _ = two_schools
    w = await _world(owner_engine, school)  # lms module on, attendance/chat absent

    # Nothing on, then portal alone: status reads, subscribe refused.
    for keys in ((), ("parent_portal",)):
        async with _flags(owner_engine, school, *keys):
            r = await client.get(P, headers=w.parent)
            assert r.status_code == 200, r.text
            assert r.json()["enabled"] is False and r.json()["mute_available"] is False
            assert r.json()["phones"] == 0
            r = await client.put(f"{P}/phone", headers=w.parent, json=Phone.new().body())
            assert r.status_code == 403
            r = await client.put(f"{P}/mute", headers=w.parent, json={"mute_present": True})
            assert r.status_code == 403

    # Flag on, module off is not a pair — for every pair.
    for module, flag in PAIRS:
        await _module(owner_engine, school, module, False)
        async with _flags(owner_engine, school, "parent_portal", flag):
            r = await client.get(P, headers=w.parent)
            assert r.json()["enabled"] is False and r.json()["mute_available"] is False
            r = await client.put(f"{P}/phone", headers=w.parent, json=Phone.new().body())
            assert r.status_code == 403, (module, flag)

    # A whole pair without the portal still does not open the parent surface.
    await _module(owner_engine, school, "lms", True)
    async with _flags(owner_engine, school, "lms_live_classes"):
        r = await client.get(P, headers=w.parent)
        assert r.json()["enabled"] is False
        r = await client.put(f"{P}/phone", headers=w.parent, json=Phone.new().body())
        assert r.status_code == 403

    # Each pair alone (with the portal) opens subscribe; only attendance
    # opens the mute.
    phones = 0
    for module, flag in PAIRS:
        for other, _flag in PAIRS:
            await _module(owner_engine, school, other, other == module)
        async with _flags(owner_engine, school, "parent_portal", flag):
            r = await client.get(P, headers=w.parent)
            assert r.json()["enabled"] is True, (module, flag, r.text)
            assert r.json()["mute_available"] is (module == "attendance")
            phone = Phone.new()
            r = await client.put(f"{P}/phone", headers=w.parent, json=phone.body())
            phones += 1
            assert r.status_code == 200 and r.json() == {"phones": phones}, r.text
            assert phone.endpoint not in r.text  # the secret address is never returned
            r = await client.put(f"{P}/mute", headers=w.parent, json={"mute_present": True})
            assert r.status_code == (200 if module == "attendance" else 403), (module, r.text)
            if module == "attendance":
                r = await client.get(P, headers=w.parent)
                assert r.json()["mute_present"] is True


async def test_parent_stranded_phone_and_own_device_only(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    vapid_key: Any,  # noqa: F811 (fixture)
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    school, _ = two_schools
    w = await _world(owner_engine, school)
    phone = Phone.new()
    async with _flags(owner_engine, school, "parent_portal", "lms_live_classes"):
        r = await client.put(f"{P}/phone", headers=w.parent, json=phone.body())
        assert r.status_code == 200 and r.json() == {"phones": 1}

        # Another parent cannot remove it; non-parents get 403 on every verb.
        r = await client.post(
            f"{P}/phone/off", headers=w.parent2, json={"endpoint": phone.endpoint}
        )
        assert r.status_code == 204
        assert (await client.get(P, headers=w.parent)).json()["phones"] == 1
        for headers in (w.sara, w.student, school.headers()):
            assert (await client.get(P, headers=headers)).status_code == 403
            r = await client.put(f"{P}/phone", headers=headers, json=Phone.new().body())
            assert r.status_code == 403
            r = await client.post(f"{P}/phone/off", headers=headers, json={"endpoint": "x"})
            assert r.status_code == 403
        assert (await client.get(P, headers={"Host": school.host})).status_code == 401

        # Unsupported push service: 422, values never echoed.
        bad = {"endpoint": "https://127.0.0.1:8001/x", "p256dh": "x", "auth": "y"}
        r = await client.put(f"{P}/phone", headers=w.parent, json=bad)
        assert r.status_code == 422 and "127.0.0.1" not in r.text

        # Server not set up for push: status says so, subscribe is 409.
        monkeypatch.delenv("VAPID_PUBLIC_KEY", raising=False)
        clear_keys()
        r = await client.get(P, headers=w.parent)
        assert r.json()["sending_configured"] is False and r.json()["public_key"] is None
        r = await client.put(f"{P}/phone", headers=w.parent, json=Phone.new().body())
        assert r.status_code == 409

    # Every feature off (portal included) and the module off: no new
    # subscribe, but status + removal still work — never stranded.
    await _module(owner_engine, school, "lms", False)
    r = await client.get(P, headers=w.parent)
    assert r.status_code == 200
    assert r.json()["enabled"] is False and r.json()["phones"] == 1
    assert r.json()["mute_available"] is False
    r = await client.put(f"{P}/phone", headers=w.parent, json=Phone.new().body())
    assert r.status_code == 403
    r = await client.put(f"{P}/mute", headers=w.parent, json={"mute_present": False})
    assert r.status_code == 403
    for _ in range(2):  # idempotent
        r = await client.post(f"{P}/phone/off", headers=w.parent, json={"endpoint": phone.endpoint})
        assert r.status_code == 204
    assert (await client.get(P, headers=w.parent)).json()["phones"] == 0


async def test_parent_live_only_school_reminder_reaches_phone(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    app_engine: AsyncEngine,
    two_schools: tuple[School, School],
    fake: FakePush,  # noqa: F811 (fixture)
    vapid_key: Any,  # noqa: F811 (fixture)
) -> None:
    """The residual exactly: live classes on, attendance alerts never on."""
    school, _ = two_schools
    w = await _world(owner_engine, school)
    phone = Phone.new()
    async with _flags(owner_engine, school, "parent_portal", "lms_live_classes"):
        r = await client.put(f"{P}/phone", headers=w.parent, json=phone.body())
        assert r.status_code == 200 and r.json() == {"phones": 1}, r.text
        r = await client.post(
            L,
            headers=w.sara,
            json=_body(
                w, start_in=timedelta(minutes=10), audience="selected", student_ids=[w.child]
            ),
        )
        assert r.status_code == 201, r.text
        out = await reminder_deliver_all(app_engine, fake.transport())
        assert out["errors"] == 0
        [got] = phone.received(fake)
        assert got["body"] == "A live class starts soon. Open the app to join."
        assert got["url"] == "/parent/live-classes"


async def test_chat_only_school_staff_and_parent_subscribe_and_receive(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    app_engine: AsyncEngine,
    two_schools: tuple[School, School],
    fake: FakePush,  # noqa: F811 (fixture)
    vapid_key: Any,  # noqa: F811 (fixture)
) -> None:
    """Chat pair alone: staff subscribe (the staff residual) and parent
    subscribe, then the worker delivers both ways — no attendance/live."""
    school, _ = two_schools
    w = await _chat_world(owner_engine, school)  # chat module on
    staff_phone, parent_phone = Phone.new(), Phone.new()
    async with _flags(owner_engine, school, "parent_portal", "teacher_parent_chat"):
        # Flag on, module off: neither surface opens.
        await _module(owner_engine, school, "chat", False)
        assert (await client.get(S, headers=w.sara)).json()["enabled"] is False
        r = await client.put(f"{S}/phone", headers=w.sara, json=staff_phone.body())
        assert r.status_code == 403
        assert (await client.get(P, headers=w.parent_a)).json()["enabled"] is False
        r = await client.put(f"{P}/phone", headers=w.parent_a, json=parent_phone.body())
        assert r.status_code == 403

        await _module(owner_engine, school, "chat", True)
        assert (await client.get(S, headers=w.sara)).json()["enabled"] is True
        r = await client.put(f"{S}/phone", headers=w.sara, json=staff_phone.body())
        assert r.status_code == 200 and r.json() == {"phones": 1}, r.text
        r = await client.get(P, headers=w.parent_a)
        assert r.json()["enabled"] is True and r.json()["mute_available"] is False
        r = await client.put(f"{P}/phone", headers=w.parent_a, json=parent_phone.body())
        assert r.status_code == 200 and r.json() == {"phones": 1}, r.text
        r = await client.put(f"{P}/mute", headers=w.parent_a, json={"mute_present": True})
        assert r.status_code == 403  # mute stays attendance-specific

        await _quiet_off(client, school.headers())
        conv = (await _start(client, w, w.sara_staff)).json()["id"]
        assert (await _send_parent(client, w, conv, "hello teacher")).status_code == 201
        out = await chat_deliver_all(app_engine, fake.transport())
        assert out["errors"] == 0
        [got] = staff_phone.received(fake)
        assert got["body"] == "You have a new message." and got["url"] == "/teacher/chat"

        r = await client.post(
            f"/api/v1/chat/conversations/{conv}/messages",
            headers=w.sara,
            json={"body": "hello parent"},
        )
        assert r.status_code == 201, r.text
        out = await chat_deliver_all(app_engine, fake.transport())
        assert out["errors"] == 0
        [got] = parent_phone.received(fake)
        assert got["body"] == "You have a new message."
        assert got["url"].startswith("/parent/chat")

    # Chat switched off: both phones still removable, neither stranded.
    for path, headers, phone in (
        (S, w.sara, staff_phone),
        (P, w.parent_a, parent_phone),
    ):
        r = await client.get(path, headers=headers)
        assert r.json()["enabled"] is False and r.json()["phones"] == 1
        r = await client.post(
            f"{path}/phone/off", headers=headers, json={"endpoint": phone.endpoint}
        )
        assert r.status_code == 204
        assert (await client.get(path, headers=headers)).json()["phones"] == 0
