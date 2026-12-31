"""Announcement push: a posted notice rings exactly who may read it.

Parents by guardian link, staff by linked staff record (the two
inboxes' targeting), due at publish_at, generic payload, author
excluded. Edits reconcile unsent rows and never re-ring; delete
cancels; spaced notices ring a recipient at most once per 10 minutes.
Announcements-only school: the pair opens both subscribe surfaces.
"""

import json
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any, cast
from uuid import UUID

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.modules.announcements.notifications import BODY, deliver_all
from tests.conftest import TEST_USER_ID, School, set_context
from tests.test_announcements import _sql
from tests.test_attendance_alerts import FakePush, Phone, fake, vapid_key  # noqa: F401
from tests.test_attendance_api import _flags_on, _h, _one, _user

pytestmark = pytest.mark.anyio

N = "/api/v1/announcements"
PA = "/api/v1/parent/alerts"
SA = "/api/v1/staff/alerts"


@dataclass
class World:
    school: School
    class_id: str  # branch 0, sections A and B
    sec_a: str
    sec_b: str
    far_sec: str  # branch 1
    child_a: str
    ids: dict[str, UUID]
    headers: dict[str, dict[str, str]]


async def _world(owner: AsyncEngine, school: School) -> World:
    b0, b1 = school.branch_ids
    ids: dict[str, UUID] = {}
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        await conn.execute(
            text(
                "INSERT INTO tenant_modules (tenant_id, module_key, enabled)"
                " VALUES (:t, 'announcements', true) ON CONFLICT DO NOTHING"
            ),
            {"t": school.id},
        )
        cls = await _one(
            conn, "INSERT INTO classes (branch_id, name) VALUES (:b, 'Grade 5') RETURNING id", b=b0
        )
        far_cls = await _one(
            conn, "INSERT INTO classes (branch_id, name) VALUES (:b, 'Grade 5') RETURNING id", b=b1
        )

        async def staff_user(role: str, branch: UUID, name: str, status: str = "active") -> UUID:
            uid = await _user(conn, role)
            staff = await _one(
                conn,
                "INSERT INTO staff (user_id, branch_id, employee_no, name, status)"
                " VALUES (:u, :b, :no, :n, :st) RETURNING id",
                u=uid,
                b=branch,
                no=f"E-{name}",
                n=name,
                st=status,
            )
            ids[name] = uid
            return cast(UUID, staff)

        teacher_a_staff = await staff_user("teacher", b0, "teacher_a")
        await staff_user("teacher", b0, "teacher_none")
        await staff_user("teacher", b1, "teacher_far")
        await staff_user("teacher", b0, "teacher_inactive", status="inactive")
        await staff_user("accountant", b0, "accountant_staff")
        await staff_user("principal", b0, "principal_staff")
        sec_a = await _one(
            conn,
            "INSERT INTO sections (class_id, name, class_teacher_id) VALUES (:c, 'A', :t)"
            " RETURNING id",
            c=cls,
            t=teacher_a_staff,
        )
        sec_b = await _one(
            conn, "INSERT INTO sections (class_id, name) VALUES (:c, 'B') RETURNING id", c=cls
        )
        far_sec = await _one(
            conn, "INSERT INTO sections (class_id, name) VALUES (:c, 'A') RETURNING id", c=far_cls
        )

        async def child(branch: UUID, section: UUID, no: str) -> str:
            family = await _one(
                conn, "INSERT INTO families (family_no) VALUES (:n) RETURNING id", n=f"F-{no}"
            )
            student = await _one(
                conn,
                "INSERT INTO students (branch_id, admission_no, family_id, first_name)"
                " VALUES (:b, :no, :f, 'Ali') RETURNING id",
                b=branch,
                no=no,
                f=family,
            )
            await conn.execute(
                text(
                    "INSERT INTO enrollments (student_id, session_id, section_id)"
                    " SELECT :s, id, :sec FROM academic_sessions WHERE is_current"
                ),
                {"s": student, "sec": section},
            )
            return str(student)

        child_a = await child(b0, sec_a, "A-1")
        child_b = await child(b0, sec_b, "B-1")
        child_far = await child(b1, far_sec, "F-1")

        async def parent(name: str, children: list[str]) -> None:
            uid = await _user(conn, "parent")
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
            for c in children:
                await conn.execute(
                    text("INSERT INTO student_guardians (student_id, guardian_id) VALUES (:s, :g)"),
                    {"s": c, "g": guardian},
                )

        await parent("parent_a", [child_a])
        await parent("parent_b", [child_b])
        await parent("parent_far", [child_far])
        await parent("parent_both", [child_a, child_far])
        await parent("parent_none", [])
        ids["accountant"] = await _user(conn, "accountant")  # no staff record
        ids["principal"] = await _user(conn, "principal")  # office, no staff record
        ids["student"] = await _user(conn, "student")
    return World(
        school=school,
        class_id=str(cls),
        sec_a=str(sec_a),
        sec_b=str(sec_b),
        far_sec=str(far_sec),
        child_a=child_a,
        ids=ids,
        headers={name: _h(school, uid) for name, uid in ids.items()},
    )


async def _post(
    client: httpx.AsyncClient, h: dict[str, str], title: str, **audience: Any
) -> dict[str, Any]:
    r = await client.post(
        N, headers=h, json={"title": title, "body": f"Secret {title}", **audience}
    )
    assert r.status_code == 201, r.text
    return cast(dict[str, Any], r.json())


async def _queue(
    owner: AsyncEngine, school: School, announcement_id: str | None = None
) -> list[Any]:
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        return list(
            (
                await conn.execute(
                    text(
                        "SELECT announcement_id, recipient_user_id, recipient_kind, state,"
                        " due_at, sent_at FROM announcement_notifications"
                        " WHERE CAST(:aid AS uuid) IS NULL OR announcement_id = :aid"
                        " ORDER BY created_at, recipient_user_id"
                    ),
                    {"aid": announcement_id},
                )
            ).all()
        )


def _names(w: World, rows: list[Any], state: str = "pending") -> set[str]:
    by_id = {uid: name for name, uid in w.ids.items()}
    return {by_id[r.recipient_user_id] for r in rows if r.state == state}


async def _subscribe(
    client: httpx.AsyncClient, w: World, name: str, phone: Phone, *, parent: bool
) -> None:
    base = PA if parent else SA
    r = await client.get(base, headers=w.headers[name])
    assert r.status_code == 200 and r.json()["enabled"] is True, (name, r.text)
    r = await client.put(f"{base}/phone", headers=w.headers[name], json=phone.body())
    assert r.status_code == 200 and r.json() == {"phones": 1}, (name, r.text)


async def test_targeting_matrix_and_generic_payload(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    app_engine: AsyncEngine,
    two_schools: tuple[School, School],
    fake: FakePush,  # noqa: F811 (fixture)
    vapid_key: Any,  # noqa: F811 (fixture)
) -> None:
    a, b = two_schools
    w = await _world(owner_engine, a)
    b0, b1 = str(a.branch_ids[0]), str(a.branch_ids[1])
    phones = {name: Phone.new() for name in ("parent_a", "parent_both", "teacher_a")}
    async with _flags_on(owner_engine, a, "announcements", "parent_portal"):
        # Announcements-only school (no attendance/live/chat/website
        # pair): both subscribe surfaces open for the audiences.
        await _subscribe(client, w, "parent_a", phones["parent_a"], parent=True)
        await _subscribe(client, w, "parent_both", phones["parent_both"], parent=True)
        await _subscribe(client, w, "teacher_a", phones["teacher_a"], parent=False)
        # No staff record / not a parent: the staff surface stays shut.
        for name in ("accountant", "student"):
            assert (await client.get(SA, headers=w.headers[name])).status_code == 403, name

        shapes: dict[str, tuple[dict[str, Any], set[str]]] = {
            "all": (
                {"audience_type": "all"},
                {
                    "parent_a",
                    "parent_b",
                    "parent_far",
                    "parent_both",
                    "parent_none",
                    "teacher_a",
                    "teacher_none",
                    "teacher_far",
                    "accountant_staff",
                    "principal_staff",
                },
            ),
            "branch0": (
                {"audience_type": "all", "branch_id": b0},
                {
                    "parent_a",
                    "parent_b",
                    "parent_both",
                    "teacher_a",
                    "teacher_none",
                    "accountant_staff",
                    "principal_staff",
                },
            ),
            "class5": (
                {"audience_type": "class", "class_id": w.class_id},
                {"parent_a", "parent_b", "parent_both", "teacher_a"},
            ),
            "secA": (
                {"audience_type": "section", "section_id": w.sec_a},
                {"parent_a", "parent_both", "teacher_a"},
            ),
            "parents": (
                {"audience_type": "role", "audience_role": "parent"},
                {"parent_a", "parent_b", "parent_far", "parent_both", "parent_none"},
            ),
            "parents1": (
                {"audience_type": "role", "audience_role": "parent", "branch_id": b1},
                {"parent_far", "parent_both"},
            ),
            "teachers": (
                {"audience_type": "role", "audience_role": "teacher"},
                {"teacher_a", "teacher_none", "teacher_far"},
            ),
            "teachers1": (
                {"audience_type": "role", "audience_role": "teacher", "branch_id": b1},
                {"teacher_far"},
            ),
            # Role notices reach staff only through the staff inbox:
            # the accountant without a staff record is not rung.
            "accountants": (
                {"audience_type": "role", "audience_role": "accountant"},
                {"accountant_staff"},
            ),
            # No student inbox exists, so nobody is rung.
            "students": ({"audience_type": "role", "audience_role": "student"}, set()),
        }
        for title, (audience, expected) in shapes.items():
            row = await _post(client, _h(a), title, **audience)
            rows = await _queue(owner_engine, a, row["id"])
            assert _names(w, rows) == expected, title
            # One row per login (parent_both has two children), the
            # author (school admin) never queued, kinds by inbox.
            assert len(rows) == len(expected), title
            assert a.user_id not in {r.recipient_user_id for r in rows}, title
            for r in rows:
                name = {uid: n for n, uid in w.ids.items()}[r.recipient_user_id]
                assert r.recipient_kind == ("parent" if name.startswith("parent") else "staff")
            await _sql(owner_engine, a, "DELETE FROM announcement_notifications")
        # Cross-school: nothing queued there.
        assert await _queue(owner_engine, b) == []

        # Author with a staff record does not ring their own phone,
        # and an edit by someone else does not queue them either.
        row = await _post(
            client, w.headers["principal_staff"], "from-principal", audience_type="all"
        )
        assert "principal_staff" not in _names(w, await _queue(owner_engine, a, row["id"]))
        r = await client.put(
            f"{N}/{row['id']}",
            headers=_h(a),
            json={"title": "edited", "body": "x", "audience_type": "all"},
        )
        assert r.status_code == 200, r.text
        assert "principal_staff" not in _names(w, await _queue(owner_engine, a, row["id"]))
        await _sql(owner_engine, a, "DELETE FROM announcement_notifications")

        # Delivery: subscribed readers ring once, generic payload,
        # deep link to their own inbox; the rest end no_phone.
        row = await _post(client, _h(a), "Winter break", audience_type="all")
        out = await deliver_all(app_engine, fake.transport())
        assert out["errors"] == 0 and out["sent"] == 3, out
        urls = {
            "parent_a": "/parent/announcements",
            "parent_both": "/parent/announcements",
            "teacher_a": "/admin/my-announcements",
        }
        for name, phone in phones.items():
            [got] = phone.received(fake)
            assert got["title"] == f"School {a.slug}"
            assert got["body"] == BODY
            assert got["url"] == urls[name]
            blob = json.dumps(got)
            assert "Winter break" not in blob and "Secret" not in blob and "Ali" not in blob
        rows = await _queue(owner_engine, a, row["id"])
        assert _names(w, rows, "sent") == set(phones)
        assert _names(w, rows, "pending") == set()


async def test_scheduled_edit_reconcile_and_delete_cancel(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    app_engine: AsyncEngine,
    two_schools: tuple[School, School],
    fake: FakePush,  # noqa: F811 (fixture)
    vapid_key: Any,  # noqa: F811 (fixture)
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    parent_phone, teacher_phone = Phone.new(), Phone.new()
    async with _flags_on(owner_engine, a, "announcements", "parent_portal"):
        await _subscribe(client, w, "parent_a", parent_phone, parent=True)
        await _subscribe(client, w, "teacher_none", teacher_phone, parent=False)

        future = datetime.now(UTC) + timedelta(days=1)
        row = await _post(
            client, _h(a), "scheduled", audience_type="all", publish_at=future.isoformat()
        )
        rows = await _queue(owner_engine, a, row["id"])
        assert "parent_a" in _names(w, rows) and "teacher_none" in _names(w, rows)
        assert all(abs((r.due_at - future).total_seconds()) < 1 for r in rows)
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 0 and parent_phone.received(fake) == []  # never early

        # Edit before send: retarget to section A. Stale recipients
        # are cancelled, section A readers stay pending.
        r = await client.put(
            f"{N}/{row['id']}",
            headers=_h(a),
            json={
                "title": "scheduled",
                "body": "x",
                "audience_type": "section",
                "section_id": w.sec_a,
                "publish_at": future.isoformat(),
            },
        )
        assert r.status_code == 200, r.text
        rows = await _queue(owner_engine, a, row["id"])
        assert _names(w, rows) == {"parent_a", "parent_both", "teacher_a"}
        assert "teacher_none" in _names(w, rows, "skipped")

        # Move publish time to now: due follows, subscribed reader rings.
        r = await client.put(
            f"{N}/{row['id']}",
            headers=_h(a),
            json={
                "title": "scheduled",
                "body": "x",
                "audience_type": "section",
                "section_id": w.sec_a,
                "publish_at": (datetime.now(UTC) - timedelta(minutes=1)).isoformat(),
            },
        )
        assert r.status_code == 200, r.text
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 1 and len(parent_phone.received(fake)) == 1
        assert teacher_phone.received(fake) == []

        # Edit after send, widening to everyone: already-rung
        # parent_a is not re-rung; newly targeted teacher_none rings.
        r = await client.put(
            f"{N}/{row['id']}",
            headers=_h(a),
            json={"title": "widened", "body": "x", "audience_type": "all"},
        )
        assert r.status_code == 200, r.text
        rows = await _queue(owner_engine, a, row["id"])
        assert "parent_a" in _names(w, rows, "sent")
        assert "parent_a" not in _names(w, rows)
        assert "teacher_none" in _names(w, rows)
        out = await deliver_all(app_engine, fake.transport())
        assert len(parent_phone.received(fake)) == 1  # no re-ring
        assert len(teacher_phone.received(fake)) == 1

        # Delete before send cancels: rows skipped, link nulled,
        # worker sends nothing for it.
        row2 = await _post(client, _h(a), "doomed", audience_type="section", section_id=w.sec_b)
        assert (await client.delete(f"{N}/{row2['id']}", headers=_h(a))).status_code == 204
        rows = [r for r in await _queue(owner_engine, a) if r.announcement_id is None]
        assert rows and all(r.state in ("skipped", "sent", "no_phone") for r in rows)
        assert _names(w, [r for r in rows if r.state == "pending"]) == set()
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 0


async def test_flood_cap_coalesce_and_lifetime_cap(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    app_engine: AsyncEngine,
    two_schools: tuple[School, School],
    fake: FakePush,  # noqa: F811 (fixture)
    vapid_key: Any,  # noqa: F811 (fixture)
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    phone = Phone.new()
    async with _flags_on(owner_engine, a, "announcements", "parent_portal"):
        await _subscribe(client, w, "parent_a", phone, parent=True)
        await _post(client, _h(a), "one", audience_type="all")
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 1 and len(phone.received(fake)) == 1
        [sent] = [r for r in await _queue(owner_engine, a) if r.state == "sent"]
        assert sent.sent_at is not None

        # Spaced second notice: capped, pending due at sent_at+10m.
        await _post(client, _h(a), "two", audience_type="all")
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 0 and len(phone.received(fake)) == 1
        pending = [
            r
            for r in await _queue(owner_engine, a)
            if r.state == "pending" and r.recipient_user_id == w.ids["parent_a"]
        ]
        assert len(pending) == 1
        assert pending[0].due_at == sent.sent_at + timedelta(minutes=10)

        # Third notice inside the window coalesces onto the newest;
        # due time is not pushed out by the flood.
        await _post(client, _h(a), "three", audience_type="all")
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 0 and len(phone.received(fake)) == 1
        pending = [
            r
            for r in await _queue(owner_engine, a)
            if r.state == "pending" and r.recipient_user_id == w.ids["parent_a"]
        ]
        assert len(pending) == 1
        assert pending[0].due_at == sent.sent_at + timedelta(minutes=10)

        # Window passes: the delayed newest rings once.
        await _sql(
            owner_engine,
            a,
            "UPDATE announcement_notifications"
            " SET sent_at = now() - make_interval(mins => 11) WHERE state = 'sent'",
        )
        await _sql(
            owner_engine,
            a,
            "UPDATE announcement_notifications SET due_at = now() WHERE state = 'pending'",
        )
        out = await deliver_all(app_engine, fake.transport())
        assert len(phone.received(fake)) == 2

        # Lifetime cap: a row that already attempted MAX_SENDS sends
        # fails closed instead of ringing again.
        await _post(client, _h(a), "four", audience_type="section", section_id=w.sec_a)
        await _sql(
            owner_engine,
            a,
            "UPDATE announcement_notifications SET send_count = 3 WHERE state = 'pending'",
        )
        out = await deliver_all(app_engine, fake.transport())
        assert len(phone.received(fake)) == 2
        mine = [
            r.state
            for r in await _queue(owner_engine, a)
            if r.recipient_user_id == w.ids["parent_a"]
        ]
        assert "failed" in mine and "pending" not in mine


async def test_revoked_eligibility_and_flag_off_drop_at_send(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    app_engine: AsyncEngine,
    two_schools: tuple[School, School],
    fake: FakePush,  # noqa: F811 (fixture)
    vapid_key: Any,  # noqa: F811 (fixture)
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    parent_phone, teacher_phone = Phone.new(), Phone.new()
    async with _flags_on(owner_engine, a, "announcements", "parent_portal"):
        await _subscribe(client, w, "parent_a", parent_phone, parent=True)
        await _subscribe(client, w, "teacher_a", teacher_phone, parent=False)

        row = await _post(client, _h(a), "secA", audience_type="section", section_id=w.sec_a)
        # Guardian link removed and staff record deactivated between
        # queue and send: neither rings; both rows drop to skipped.
        await _sql(
            owner_engine,
            a,
            "DELETE FROM student_guardians WHERE student_id = :s"
            " AND guardian_id IN (SELECT id FROM guardians WHERE user_id = :u)",
            s=w.child_a,
            u=w.ids["parent_a"],
        )
        await _sql(
            owner_engine,
            a,
            "UPDATE staff SET status = 'inactive' WHERE user_id = :u",
            u=w.ids["teacher_a"],
        )
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 0
        assert parent_phone.received(fake) == [] and teacher_phone.received(fake) == []
        rows = await _queue(owner_engine, a, row["id"])
        assert {"parent_a", "teacher_a"} <= _names(w, rows, "skipped")

        # Flag switched off between queue and send: rows drop.
        row2 = await _post(client, _h(a), "all", audience_type="all")
        async with owner_engine.begin() as conn:
            await set_context(conn, None, TEST_USER_ID)
            await conn.execute(
                text("UPDATE feature_flags SET stage = 'off' WHERE key = 'announcements'")
            )
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 0
        rows = await _queue(owner_engine, a, row2["id"])
        assert _names(w, rows) == set()
        async with owner_engine.begin() as conn:
            await set_context(conn, None, TEST_USER_ID)
            await conn.execute(
                text("UPDATE feature_flags SET stage = 'pilot' WHERE key = 'announcements'")
            )


async def test_parent_portal_off_queues_staff_only(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    vapid_key: Any,  # noqa: F811 (fixture)
) -> None:
    """Without parent_portal parents cannot read the inbox, so they
    are not queued and cannot subscribe; staff still are/can."""
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, "announcements"):
        r = await client.get(PA, headers=w.headers["parent_a"])
        assert r.status_code == 200 and r.json()["enabled"] is False, r.text
        r = await client.put(f"{PA}/phone", headers=w.headers["parent_a"], json=Phone.new().body())
        assert r.status_code == 403
        r = await client.get(SA, headers=w.headers["teacher_a"])
        assert r.status_code == 200 and r.json()["enabled"] is True, r.text

        row = await _post(client, _h(a), "staff-only", audience_type="all")
        names = _names(w, await _queue(owner_engine, a, row["id"]))
        assert names == {
            "teacher_a",
            "teacher_none",
            "teacher_far",
            "accountant_staff",
            "principal_staff",
        }
