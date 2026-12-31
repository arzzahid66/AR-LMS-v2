"""Teacher/staff phone push alerts: the own-device subscribe surface.

Regression for the live-class reminders gap: reminders queue the host
teacher, but the only subscribe API was the parent attendance-alerts flow,
so a teacher who is not also a parent could never receive one (`no_phone`).
"""

from datetime import timedelta
from typing import Any
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.modules.lms.reminders import deliver_all
from tests.conftest import TEST_USER_ID, School, set_context
from tests.test_attendance_alerts import FakePush, Phone, clear_keys, fake, vapid_key  # noqa: F401
from tests.test_attendance_api import _flags_on
from tests.test_lms_live import FLAGS, L, _body, _world

pytestmark = pytest.mark.anyio

S = "/api/v1/staff/alerts"


async def _module(owner: AsyncEngine, school: School, key: str, enabled: bool) -> None:
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        await conn.execute(
            text(
                "INSERT INTO tenant_modules (tenant_id, module_key, enabled)"
                " VALUES (:t, :k, :e)"
                " ON CONFLICT (tenant_id, module_key) DO UPDATE SET enabled = EXCLUDED.enabled"
            ),
            {"t": school.id, "k": key, "e": enabled},
        )


async def test_teacher_subscribes_and_live_reminder_reaches_her_phone(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    app_engine: AsyncEngine,
    two_schools: tuple[School, School],
    fake: FakePush,  # noqa: F811 (fixture)
    vapid_key: Any,  # noqa: F811 (fixture)
) -> None:
    school, _ = two_schools
    w = await _world(owner_engine, school)
    phone = Phone.new()
    # Live classes on, attendance alerts never enabled: the old gap exactly.
    async with _flags_on(owner_engine, school, *FLAGS):
        r = await client.get(S, headers=w.sara)
        assert r.status_code == 200, r.text
        assert r.json() == {
            "enabled": True,
            "sending_configured": True,
            "public_key": vapid_key.public_key,
            "phones": 0,
        }
        # A user_id in the body is ignored: the login comes from the token.
        body = {**phone.body(), "user_id": str(uuid4())}
        r = await client.put(f"{S}/phone", headers=w.sara, json=body)
        assert r.status_code == 200 and r.json() == {"phones": 1}, r.text
        assert phone.endpoint not in r.text  # the secret address is never returned
        r = await client.put(f"{S}/phone", headers=w.sara, json=phone.body())
        assert r.json() == {"phones": 1}  # repeat on app start: still one phone

        # Another teacher sees only his own phones and cannot remove Sara's.
        r = await client.get(S, headers=w.bilal)
        assert r.json()["phones"] == 0
        r = await client.post(f"{S}/phone/off", headers=w.bilal, json={"endpoint": phone.endpoint})
        assert r.status_code == 204
        r = await client.get(S, headers=w.sara)
        assert r.json()["phones"] == 1

        # The reminder queued for the host teacher now has a phone to ring.
        r = await client.post(
            L,
            headers=w.sara,
            json=_body(
                w,
                start_in=timedelta(minutes=10),
                audience="selected",
                student_ids=[w.child],
            ),
        )
        assert r.status_code == 201, r.text
        out = await deliver_all(app_engine, fake.transport())
        assert out["errors"] == 0
        [got] = phone.received(fake)
        assert got["body"] == "Your live class starts soon. Open the app to start it."
        assert got["url"] == "/teacher/live-classes"

        # Turning her own phone off works and is idempotent.
        for _ in range(2):
            r = await client.post(
                f"{S}/phone/off", headers=w.sara, json={"endpoint": phone.endpoint}
            )
            assert r.status_code == 204
        r = await client.get(S, headers=w.sara)
        assert r.json()["phones"] == 0


async def test_gating_needs_a_whole_module_and_flag_pair(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    vapid_key: Any,  # noqa: F811 (fixture)
) -> None:
    school, _ = two_schools
    w = await _world(owner_engine, school)  # lms module on, no flags
    phone, phone2 = Phone.new(), Phone.new()

    r = await client.get(S, headers=w.sara)
    assert r.json()["enabled"] is False and r.json()["phones"] == 0
    r = await client.put(f"{S}/phone", headers=w.sara, json=phone.body())
    assert r.status_code == 403  # both features off

    async with _flags_on(owner_engine, school, "lms_live_classes"):
        await _module(owner_engine, school, "lms", False)
        r = await client.get(S, headers=w.sara)
        assert r.json()["enabled"] is False  # flag on, module off: not a pair
        r = await client.put(f"{S}/phone", headers=w.sara, json=phone.body())
        assert r.status_code == 403
        await _module(owner_engine, school, "lms", True)
        r = await client.put(f"{S}/phone", headers=w.sara, json=phone.body())
        assert r.status_code == 200 and r.json() == {"phones": 1}

    # The attendance pair opens it too, with live classes off.
    await _module(owner_engine, school, "lms", False)
    await _module(owner_engine, school, "attendance", True)
    async with _flags_on(owner_engine, school, "attendance_alerts"):
        r = await client.get(S, headers=w.sara)
        assert r.json()["enabled"] is True and r.json()["phones"] == 1
        r = await client.put(f"{S}/phone", headers=w.sara, json=phone2.body())
        assert r.status_code == 200 and r.json() == {"phones": 2}

    # Feature off again: no new subscribe, but status + removal still work,
    # so a phone is never stranded on the account.
    r = await client.put(f"{S}/phone", headers=w.sara, json=Phone.new().body())
    assert r.status_code == 403
    r = await client.get(S, headers=w.sara)
    assert r.json()["enabled"] is False and r.json()["phones"] == 2
    r = await client.post(f"{S}/phone/off", headers=w.sara, json={"endpoint": phone.endpoint})
    assert r.status_code == 204
    r = await client.get(S, headers=w.sara)
    assert r.json()["phones"] == 1


async def test_only_active_staff_logins_may_subscribe(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    vapid_key: Any,  # noqa: F811 (fixture)
) -> None:
    school, _ = two_schools
    w = await _world(owner_engine, school)
    async with _flags_on(owner_engine, school, "lms_live_classes"):
        # No staff record and no school-wide website.view: parent,
        # student, accountant and viewer get 403 on every verb. The
        # principal and school admin hold website.view school-wide
        # (admission-inquiry pushes ring them), so the surface opens
        # for them even without a staff record.
        for headers in (w.parent, w.student, w.accountant, w.viewer):
            assert (await client.get(S, headers=headers)).status_code == 403
            r = await client.put(f"{S}/phone", headers=headers, json=Phone.new().body())
            assert r.status_code == 403
            r = await client.post(f"{S}/phone/off", headers=headers, json={"endpoint": "x"})
            assert r.status_code == 403
        assert (await client.get(S, headers={"Host": school.host})).status_code == 401
        for headers in (w.principal, school.headers()):
            r = await client.get(S, headers=headers)
            assert r.status_code == 200 and r.json()["enabled"] is True, r.text

        phone = Phone.new()
        r = await client.put(f"{S}/phone", headers=w.sara, json=phone.body())
        assert r.status_code == 200
        async with owner_engine.begin() as conn:
            await set_context(conn, school.id, TEST_USER_ID)
            await conn.execute(
                text("UPDATE staff SET status = 'inactive' WHERE id = :s"), {"s": w.sara_staff}
            )
        # Inactive: cannot subscribe a new phone, can still see/remove her own.
        # Status says enabled=false (the UI must not offer a Turn on that 403s)
        # while phones stays visible, so the turn-off card can still show.
        r = await client.put(f"{S}/phone", headers=w.sara, json=Phone.new().body())
        assert r.status_code == 403
        r = await client.get(S, headers=w.sara)
        assert r.status_code == 200 and r.json()["phones"] == 1
        assert r.json()["enabled"] is False
        r = await client.post(f"{S}/phone/off", headers=w.sara, json={"endpoint": phone.endpoint})
        assert r.status_code == 204
        r = await client.get(S, headers=w.sara)
        assert r.json()["phones"] == 0


async def test_cross_school_isolation_and_bad_subscriptions(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    vapid_key: Any,  # noqa: F811 (fixture)
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    a, b = two_schools
    wa = await _world(owner_engine, a)
    wb = await _world(owner_engine, b)
    phone = Phone.new()
    async with _flags_on(owner_engine, a, "lms_live_classes"):
        # Pilot is school A only: B's teacher cannot subscribe.
        r = await client.get(S, headers=wb.sara)
        assert r.json()["enabled"] is False
        r = await client.put(f"{S}/phone", headers=wb.sara, json=phone.body())
        assert r.status_code == 403

        r = await client.put(f"{S}/phone", headers=wa.sara, json=phone.body())
        assert r.status_code == 200 and r.json() == {"phones": 1}

        # Unsupported push service / bad keys: 422, values never echoed.
        bad = {"endpoint": "https://127.0.0.1:8001/x", "p256dh": "x", "auth": "y"}
        r = await client.put(f"{S}/phone", headers=wa.sara, json=bad)
        assert r.status_code == 422 and "127.0.0.1" not in r.text
        bad_keys = {**Phone.new().body(), "auth": "AAAA"}
        r = await client.put(f"{S}/phone", headers=wa.sara, json=bad_keys)
        assert r.status_code == 422

        async with _flags_on(owner_engine, b, "lms_live_classes"):
            # Same device endpoint in another school is a separate row
            # (unique per tenant): B subscribing/removing it never
            # touches A's subscription.
            r = await client.put(f"{S}/phone", headers=wb.sara, json=phone.body())
            assert r.status_code == 200 and r.json() == {"phones": 1}
            r = await client.get(S, headers=wa.sara)
            assert r.json()["phones"] == 1
            r = await client.post(
                f"{S}/phone/off", headers=wb.sara, json={"endpoint": phone.endpoint}
            )
            assert r.status_code == 204
            r = await client.get(S, headers=wa.sara)
            assert r.json()["phones"] == 1

        # Server not set up for push: status says so, subscribe is 409.
        monkeypatch.delenv("VAPID_PUBLIC_KEY", raising=False)
        clear_keys()
        r = await client.get(S, headers=wa.sara)
        assert r.json()["sending_configured"] is False and r.json()["public_key"] is None
        r = await client.put(f"{S}/phone", headers=wa.sara, json=Phone.new().body())
        assert r.status_code == 409
