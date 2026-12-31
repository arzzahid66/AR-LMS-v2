"""Fee challan push: generating challans rings exactly their parents.

Guardian-linked parents of each newly issued challan's student
(the parent fees screen's targeting), one row per challan +
parent so a bulk generate coalesces siblings to one ring, generic
payload, at most one ring per parent per 10 minutes. Fees-only
school: the ("fees", "parent_portal") pair opens the parent
subscribe surface.
"""

import json
from dataclasses import dataclass
from datetime import timedelta
from typing import Any, cast
from uuid import UUID

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.modules.fees.notifications import BODY, deliver_all, purge_old, queue_fee_challan_push
from tests.conftest import TEST_USER_ID, School, set_context
from tests.test_announcements import _sql
from tests.test_attendance_alerts import FakePush, Phone, fake, vapid_key  # noqa: F401
from tests.test_attendance_api import _flags_on, _h, _one, _user
from tests.test_fees_api import Fees, generate, setup_fees

pytestmark = pytest.mark.anyio

F = "/api/v1/fees"
PA = "/api/v1/parent/alerts"


@dataclass
class World:
    fees: Fees
    ids: dict[str, UUID]
    guardians: dict[str, UUID]
    headers: dict[str, dict[str, str]]


async def _world(client: httpx.AsyncClient, owner: AsyncEngine, school: School) -> World:
    fees = await setup_fees(client, owner, school)
    ids: dict[str, UUID] = {}
    guardians: dict[str, UUID] = {}
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)

        async def parent(name: str, children: list[str], role: str = "parent") -> None:
            uid = await _user(conn, role)
            ids[name] = uid
            if not children:
                return
            guardian = await _one(
                conn,
                "INSERT INTO guardians (family_id, user_id, first_name, relation)"
                " SELECT family_id, :u, 'Aslam', 'father' FROM students WHERE id = :s"
                " RETURNING id",
                u=uid,
                s=children[0],
            )
            guardians[name] = cast(UUID, guardian)
            for c in children:
                await conn.execute(
                    text("INSERT INTO student_guardians (student_id, guardian_id) VALUES (:s, :g)"),
                    {"s": c, "g": guardian},
                )

        await parent("parent_siblings", fees.students[:2])  # two children, one class
        await parent("parent_one", fees.students[2:])
        await parent("parent_far", [fees.far_student])
        await parent("parent_none", [])
        await parent("guardian_no_role", fees.students[:1], role="student")
        await parent("parent_disabled", fees.students[:1])
        await conn.execute(
            text("UPDATE users SET status = 'disabled' WHERE id = :u"),
            {"u": ids["parent_disabled"]},
        )
        await parent("parent_temp_expired", fees.students[:1])
        await conn.execute(
            text(
                "UPDATE users SET temp_password_expires_at = now() - interval '1 day' WHERE id = :u"
            ),
            {"u": ids["parent_temp_expired"]},
        )
    return World(fees, ids, guardians, {n: _h(school, uid) for n, uid in ids.items()})


async def _queue(owner: AsyncEngine, school: School) -> list[Any]:
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        return list(
            (
                await conn.execute(
                    text(
                        "SELECT challan_id, recipient_user_id, state, due_at, sent_at, send_count"
                        " FROM fee_challan_notifications ORDER BY created_at, recipient_user_id"
                    )
                )
            ).all()
        )


def _names(w: World, rows: list[Any], state: str = "pending") -> set[str]:
    by_id = {uid: name for name, uid in w.ids.items()}
    return {by_id[r.recipient_user_id] for r in rows if r.state == state}


def _mine(w: World, rows: list[Any], name: str) -> list[Any]:
    return [r for r in rows if r.recipient_user_id == w.ids[name]]


async def _subscribe(client: httpx.AsyncClient, w: World, name: str, phone: Phone) -> None:
    r = await client.get(PA, headers=w.headers[name])
    assert r.status_code == 200 and r.json()["enabled"] is True, (name, r.text)
    r = await client.put(f"{PA}/phone", headers=w.headers[name], json=phone.body())
    assert r.status_code == 200 and r.json() == {"phones": 1}, (name, r.text)


async def _set_flag_stage(owner: AsyncEngine, key: str, stage: str) -> None:
    async with owner.begin() as conn:
        await set_context(conn, None, TEST_USER_ID)
        await conn.execute(
            text("UPDATE feature_flags SET stage = :s WHERE key = :k"), {"s": stage, "k": key}
        )


async def test_targeting_bulk_siblings_and_generic_payload(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    app_engine: AsyncEngine,
    two_schools: tuple[School, School],
    fake: FakePush,  # noqa: F811 (fixture)
    vapid_key: Any,  # noqa: F811 (fixture)
) -> None:
    a, b = two_schools
    w = await _world(client, owner_engine, a)
    phones = {name: Phone.new() for name in ("parent_siblings", "parent_far")}
    async with _flags_on(owner_engine, a, "parent_portal"):
        # Fees-only school (no attendance/live/chat/website/
        # announcements/diary/exams/leave pair): subscribing opens.
        await _subscribe(client, w, "parent_siblings", phones["parent_siblings"])
        await _subscribe(client, w, "parent_far", phones["parent_far"])

        # Bulk generate for the class: one row per challan + parent.
        # The sibling parent gets two rows; not queued: a guardian
        # without the parent role, a disabled or temp-password-
        # expired login, a parent with no child, the far-branch
        # parent (their class was not generated), the office admin.
        made = await generate(client, w.fees)
        assert made["created"] == 3, made
        rows = await _queue(owner_engine, a)
        assert _names(w, rows) == {"parent_siblings", "parent_one"}
        assert len(_mine(w, rows, "parent_siblings")) == 2
        assert len(rows) == 3
        assert a.user_id not in {r.recipient_user_id for r in rows}
        assert await _queue(owner_engine, b) == []  # cross-school: nothing

        # Generating again issues nothing and queues nothing: rows
        # and due times are unchanged (no requeue, no duplicate).
        due_before = {(r.challan_id, r.recipient_user_id): r.due_at for r in rows}
        again = await generate(client, w.fees)
        assert again["created"] == 0, again
        rows = await _queue(owner_engine, a)
        assert len(rows) == 3
        assert {(r.challan_id, r.recipient_user_id): r.due_at for r in rows} == due_before

        # Delivery: siblings coalesce to ONE ring with the generic
        # payload (no amount, month, challan number or child name);
        # parent_one (no phone) ends no_phone; far parent not rung.
        out = await deliver_all(app_engine, fake.transport())
        assert out["errors"] == 0 and out["sent"] == 1, out
        [got] = phones["parent_siblings"].received(fake)
        assert got["title"] == f"School {a.slug}"
        assert got["body"] == BODY
        assert got["url"] == "/parent/fees"
        blob = json.dumps(got)
        for secret in ("Ali", "CH-", w.fees.period, "2500", "250000"):
            assert secret not in blob
        assert phones["parent_far"].received(fake) == []
        rows = await _queue(owner_engine, a)
        assert {r.state for r in _mine(w, rows, "parent_siblings")} == {"sent", "skipped"}
        assert _names(w, rows, "no_phone") == {"parent_one"}

        # A repeat generate after the ring still rings nothing.
        await generate(client, w.fees)
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 0 and len(phones["parent_siblings"].received(fake)) == 1


async def test_void_before_send_drops_and_regenerate_rings(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    app_engine: AsyncEngine,
    two_schools: tuple[School, School],
    fake: FakePush,  # noqa: F811 (fixture)
    vapid_key: Any,  # noqa: F811 (fixture)
) -> None:
    a, _ = two_schools
    w = await _world(client, owner_engine, a)
    phone = Phone.new()
    async with _flags_on(owner_engine, a, "parent_portal"):
        await _subscribe(client, w, "parent_far", phone)
        made = await generate(client, w.fees, class_id=w.fees.far_class)
        [challan_id] = made["challan_ids"]
        assert _names(w, await _queue(owner_engine, a)) == {"parent_far"}

        # Void before send: the queued row drops, no ring (the
        # voided challan does not exist on the parent screen).
        r = await client.post(
            f"{F}/challans/{challan_id}/void", headers=w.fees.h, json={"reason": "wrong class"}
        )
        assert r.status_code == 200, r.text
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 0 and phone.received(fake) == []
        assert _names(w, await _queue(owner_engine, a), "skipped") == {"parent_far"}

        # Regenerate issues a NEW challan with its own row; it rings
        # once (the voided row never rang, so no cap anchor).
        made = await generate(client, w.fees, class_id=w.fees.far_class)
        assert made["created"] == 1 and made["challan_ids"] != [challan_id]
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 1 and len(phone.received(fake)) == 1

        # Void AFTER the ring + regenerate inside 10 minutes: the
        # sent row stays as the cap anchor, so the correction is
        # delayed to sent_at + 10m, not rung at once and not lost.
        [sent] = [
            r for r in _mine(w, await _queue(owner_engine, a), "parent_far") if r.state == "sent"
        ]
        [live_id] = made["challan_ids"]
        r = await client.post(
            f"{F}/challans/{live_id}/void", headers=w.fees.h, json={"reason": "wrong amount"}
        )
        assert r.status_code == 200, r.text
        await generate(client, w.fees, class_id=w.fees.far_class)
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 0 and len(phone.received(fake)) == 1
        [pending] = [
            r for r in _mine(w, await _queue(owner_engine, a), "parent_far") if r.state == "pending"
        ]
        assert pending.due_at == sent.sent_at + timedelta(minutes=10)


async def test_flood_cap_lifetime_expiry_and_purge(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    app_engine: AsyncEngine,
    two_schools: tuple[School, School],
    fake: FakePush,  # noqa: F811 (fixture)
    vapid_key: Any,  # noqa: F811 (fixture)
) -> None:
    a, _ = two_schools
    w = await _world(client, owner_engine, a)
    phone = Phone.new()
    async with _flags_on(owner_engine, a, "parent_portal"):
        await _subscribe(client, w, "parent_siblings", phone)
        await generate(client, w.fees)
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 1 and len(phone.received(fake)) == 1
        [sent] = [
            r
            for r in _mine(w, await _queue(owner_engine, a), "parent_siblings")
            if r.state == "sent"
        ]

        # Next month generated minutes later: capped, pending, due
        # exactly at sent_at + 10m (delayed, never dropped).
        await generate(client, w.fees, period=w.fees.month(-1))
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 0 and len(phone.received(fake)) == 1
        pending = [
            r
            for r in _mine(w, await _queue(owner_engine, a), "parent_siblings")
            if r.state == "pending"
        ]
        assert pending and all(r.due_at == sent.sent_at + timedelta(minutes=10) for r in pending)

        # Window passes: the delayed rows coalesce to one ring.
        await _sql(
            owner_engine,
            a,
            "UPDATE fee_challan_notifications"
            " SET sent_at = now() - make_interval(mins => 11) WHERE state = 'sent'",
        )
        await _sql(
            owner_engine,
            a,
            "UPDATE fee_challan_notifications SET due_at = now() WHERE state = 'pending'",
        )
        out = await deliver_all(app_engine, fake.transport())
        assert len(phone.received(fake)) == 2

        # Lifetime cap: a row at send_count 3 fails closed; a repeat
        # queue call for its challan cannot requeue it past the cap,
        # and a requeue of an ended row keeps its count (2 stays 2).
        made = await generate(client, w.fees, period=w.fees.month(-2))
        mine = [
            r
            for r in _mine(w, await _queue(owner_engine, a), "parent_siblings")
            if r.state == "pending"
        ]
        assert len(mine) == 2
        capped, kept = mine[0], mine[1]
        await _sql(
            owner_engine,
            a,
            "UPDATE fee_challan_notifications SET send_count = 3 WHERE challan_id = :c"
            " AND recipient_user_id = :u",
            c=capped.challan_id,
            u=w.ids["parent_siblings"],
        )
        await _sql(
            owner_engine,
            a,
            "UPDATE fee_challan_notifications SET state = 'skipped', send_count = 2"
            " WHERE challan_id = :c AND recipient_user_id = :u",
            c=kept.challan_id,
            u=w.ids["parent_siblings"],
        )
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            await queue_fee_challan_push(conn, [UUID(x) for x in made["challan_ids"]])
        rows = {r.challan_id: r for r in _mine(w, await _queue(owner_engine, a), "parent_siblings")}
        assert rows[kept.challan_id].state == "pending"
        assert rows[kept.challan_id].send_count == 2
        await _sql(
            owner_engine,
            a,
            "UPDATE fee_challan_notifications"
            " SET sent_at = now() - make_interval(mins => 11) WHERE state = 'sent'",
        )
        out = await deliver_all(app_engine, fake.transport())
        assert len(phone.received(fake)) == 3  # only the kept row rings
        rows = {r.challan_id: r for r in _mine(w, await _queue(owner_engine, a), "parent_siblings")}
        assert rows[capped.challan_id].state == "failed"
        assert rows[capped.challan_id].send_count == 3
        assert rows[kept.challan_id].state == "sent"
        assert rows[kept.challan_id].send_count == 3

        # Expiry: due more than 3 days ago never rings. Purge:
        # rows due more than 90 days ago are removed, newer kept.
        await generate(client, w.fees, class_id=w.fees.far_class)
        await _sql(
            owner_engine,
            a,
            "UPDATE fee_challan_notifications SET due_at = now() - interval '4 days'"
            " WHERE state = 'pending'",
        )
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 0
        assert "parent_far" in _names(w, await _queue(owner_engine, a), "expired")
        await _sql(
            owner_engine,
            a,
            "UPDATE fee_challan_notifications SET due_at = now() - interval '91 days'"
            " WHERE state = 'expired'",
        )
        assert await purge_old(app_engine) >= 1
        assert _mine(w, await _queue(owner_engine, a), "parent_far") == []
        assert _mine(w, await _queue(owner_engine, a), "parent_siblings")


async def test_revoked_eligibility_and_off_switches_drop_at_send(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    app_engine: AsyncEngine,
    two_schools: tuple[School, School],
    fake: FakePush,  # noqa: F811 (fixture)
    vapid_key: Any,  # noqa: F811 (fixture)
) -> None:
    """Each revocation gets a fresh far-class challan (a new month):
    the row queued while eligible must drop at send, never ring."""
    a, _ = two_schools
    w = await _world(client, owner_engine, a)
    phone = Phone.new()
    back = 0

    async def queued() -> None:
        nonlocal back
        back += 1
        made = await generate(client, w.fees, class_id=w.fees.far_class, period=w.fees.month(back))
        assert made["created"] == 1, made
        assert "parent_far" in _names(w, await _queue(owner_engine, a))

    async def dropped(state: str = "skipped") -> None:
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 0 and phone.received(fake) == []
        assert "parent_far" in _names(w, await _queue(owner_engine, a), state)

    async with _flags_on(owner_engine, a, "parent_portal"):
        await _subscribe(client, w, "parent_far", phone)

        # Guardian link removed between queue and send.
        await queued()
        await _sql(
            owner_engine,
            a,
            "DELETE FROM student_guardians WHERE guardian_id = :g",
            g=w.guardians["parent_far"],
        )
        await dropped()
        await _sql(
            owner_engine,
            a,
            "INSERT INTO student_guardians (student_id, guardian_id) VALUES (:s, :g)",
            s=w.fees.far_student,
            g=w.guardians["parent_far"],
        )

        # Portal off at send.
        await queued()
        await _set_flag_stage(owner_engine, "parent_portal", "off")
        await dropped()
        await _set_flag_stage(owner_engine, "parent_portal", "pilot")

        # Fees module off at send.
        await queued()
        await _sql(
            owner_engine, a, "UPDATE tenant_modules SET enabled = false WHERE module_key = 'fees'"
        )
        await dropped()
        await _sql(
            owner_engine, a, "UPDATE tenant_modules SET enabled = true WHERE module_key = 'fees'"
        )

        # School suspended at send.
        await queued()
        await _sql(owner_engine, a, "UPDATE tenants SET status = 'suspended' WHERE id = :t", t=a.id)
        await dropped()
        await _sql(owner_engine, a, "UPDATE tenants SET status = 'active' WHERE id = :t", t=a.id)

        # Parent role removed at send.
        await queued()
        await _sql(
            owner_engine,
            a,
            "DELETE FROM user_roles WHERE user_id = :u AND role_id IN"
            " (SELECT id FROM roles WHERE key = 'parent')",
            u=w.ids["parent_far"],
        )
        await dropped()
        await _sql(
            owner_engine,
            a,
            "INSERT INTO user_roles (user_id, role_id)"
            " SELECT :u, id FROM roles WHERE key = 'parent'",
            u=w.ids["parent_far"],
        )

        # Phone on a stale token version (password changed since
        # subscribing) is not rung.
        await queued()
        await _sql(
            owner_engine,
            a,
            "UPDATE users SET token_version = 1 WHERE id = :u",
            u=w.ids["parent_far"],
        )
        await dropped(state="no_phone")


async def test_portal_off_queues_nothing_and_fees_only_subscribe(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    app_engine: AsyncEngine,
    two_schools: tuple[School, School],
    fake: FakePush,  # noqa: F811 (fixture)
    vapid_key: Any,  # noqa: F811 (fixture)
) -> None:
    """Without parent_portal parents cannot read challans, so they
    are not queued and cannot subscribe; the office generate still
    works. With the portal on, the fees pair alone opens
    subscribing, and the next generate rings."""
    a, _ = two_schools
    w = await _world(client, owner_engine, a)
    phone = Phone.new()

    # Fees module off: generate itself is refused, queue empty.
    await _sql(
        owner_engine, a, "UPDATE tenant_modules SET enabled = false WHERE module_key = 'fees'"
    )
    r = await client.post(f"{F}/challans/generate", headers=w.fees.h, json=w.fees.body())
    assert r.status_code == 403, r.text
    assert await _queue(owner_engine, a) == []
    await _sql(
        owner_engine, a, "UPDATE tenant_modules SET enabled = true WHERE module_key = 'fees'"
    )

    # Portal off (flag default): cannot subscribe; generate queues
    # nobody.
    r = await client.get(PA, headers=w.headers["parent_siblings"])
    assert r.status_code == 200 and r.json()["enabled"] is False, r.text
    r = await client.put(f"{PA}/phone", headers=w.headers["parent_siblings"], json=phone.body())
    assert r.status_code == 403
    made = await generate(client, w.fees)
    assert made["created"] == 3
    assert await _queue(owner_engine, a) == []

    async with _flags_on(owner_engine, a, "parent_portal"):
        # Fees-only pair + portal: subscribing opens. The earlier
        # generate does not retro-queue; the next month rings.
        await _subscribe(client, w, "parent_siblings", phone)
        assert await _queue(owner_engine, a) == []
        await generate(client, w.fees, period=w.fees.month(-1))
        assert _names(w, await _queue(owner_engine, a)) == {"parent_siblings", "parent_one"}
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 1 and len(phone.received(fake)) == 1
        [got] = phone.received(fake)
        assert got["body"] == BODY and got["url"] == "/parent/fees"
