"""Diary push: writing homework rings exactly the section's parents.

Guardian-linked parents of active students enrolled in the section in
the current session (the parent diary's targeting), coalesced per
section + entry_date + parent so a day's subjects and edits ring
once, generic payload, at most one ring per parent per 10 minutes.
Diary-only school: the pair opens the parent subscribe surface.
"""

import json
from dataclasses import dataclass
from datetime import date, timedelta
from typing import Any, cast
from uuid import UUID

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.modules.diary.notifications import BODY, deliver_all
from tests.conftest import TEST_USER_ID, School, set_context
from tests.test_announcements import _sql
from tests.test_attendance_alerts import FakePush, Phone, fake, vapid_key  # noqa: F401
from tests.test_attendance_api import _flags_on, _h, _one, _user

pytestmark = pytest.mark.anyio

N = "/api/v1/diary"
PA = "/api/v1/parent/alerts"


@dataclass
class World:
    school: School
    sec_a: str
    sec_b: str
    far_sec: str
    math: str
    english: str
    urdu: str
    child_a: str
    ids: dict[str, UUID]
    guardians: dict[str, UUID]
    headers: dict[str, dict[str, str]]
    today: date


async def _world(owner: AsyncEngine, school: School) -> World:
    b0, b1 = school.branch_ids
    ids: dict[str, UUID] = {}
    guardians: dict[str, UUID] = {}
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        await conn.execute(
            text(
                "INSERT INTO tenant_modules (tenant_id, module_key, enabled)"
                " VALUES (:t, 'diary', true) ON CONFLICT DO NOTHING"
            ),
            {"t": school.id},
        )
        today = await _one(
            conn,
            "SELECT (now() AT TIME ZONE timezone)::date FROM tenants WHERE id = :t",
            t=school.id,
        )
        cls = await _one(
            conn, "INSERT INTO classes (branch_id, name) VALUES (:b, 'Grade 5') RETURNING id", b=b0
        )
        far_cls = await _one(
            conn, "INSERT INTO classes (branch_id, name) VALUES (:b, 'Grade 5') RETURNING id", b=b1
        )
        subjects = {}
        for name in ("Math", "English", "Urdu"):
            subjects[name] = await _one(
                conn, "INSERT INTO subjects (name) VALUES (:n) RETURNING id", n=name
            )
            for class_id in (cls, far_cls):
                await conn.execute(
                    text("INSERT INTO class_subjects (class_id, subject_id) VALUES (:c, :s)"),
                    {"c": class_id, "s": subjects[name]},
                )
        sec_a = await _one(
            conn, "INSERT INTO sections (class_id, name) VALUES (:c, 'A') RETURNING id", c=cls
        )
        sec_b = await _one(
            conn, "INSERT INTO sections (class_id, name) VALUES (:c, 'B') RETURNING id", c=cls
        )
        far_sec = await _one(
            conn, "INSERT INTO sections (class_id, name) VALUES (:c, 'A') RETURNING id", c=far_cls
        )

        async def child(
            branch: UUID,
            section: UUID | None,
            no: str,
            *,
            student_status: str = "active",
            enrollment_status: str = "enrolled",
        ) -> str:
            family = await _one(
                conn, "INSERT INTO families (family_no) VALUES (:n) RETURNING id", n=f"F-{no}"
            )
            student = await _one(
                conn,
                "INSERT INTO students (branch_id, admission_no, family_id, first_name, status)"
                " VALUES (:b, :no, :f, 'Ali', :st) RETURNING id",
                b=branch,
                no=no,
                f=family,
                st=student_status,
            )
            if section is not None:
                await conn.execute(
                    text(
                        "INSERT INTO enrollments (student_id, session_id, section_id, status)"
                        " SELECT :s, id, :sec, :st FROM academic_sessions WHERE is_current"
                    ),
                    {"s": student, "sec": section, "st": enrollment_status},
                )
            return str(student)

        child_a = await child(b0, sec_a, "A-1")
        child_a2 = await child(b0, sec_a, "A-2")  # sibling in the same section
        child_b = await child(b0, sec_b, "B-1")
        child_far = await child(b1, far_sec, "F-1")
        child_inactive = await child(b0, sec_a, "A-3", student_status="inactive")
        child_left = await child(b0, sec_a, "A-4", enrollment_status="left")
        child_unenrolled = await child(b0, None, "A-5")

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

        await parent("parent_a", [child_a, child_a2])
        await parent("parent_ab", [child_a, child_b])
        await parent("parent_b", [child_b])
        await parent("parent_far", [child_far])
        await parent("parent_none", [])
        await parent("parent_inactive", [child_inactive])
        await parent("parent_left", [child_left])
        await parent("parent_unenrolled", [child_unenrolled])
        await parent("guardian_no_role", [child_a], role="student")
        await parent("parent_disabled", [child_a])
        await conn.execute(
            text("UPDATE users SET status = 'disabled' WHERE id = :u"),
            {"u": ids["parent_disabled"]},
        )
    return World(
        school=school,
        sec_a=str(sec_a),
        sec_b=str(sec_b),
        far_sec=str(far_sec),
        math=str(subjects["Math"]),
        english=str(subjects["English"]),
        urdu=str(subjects["Urdu"]),
        child_a=child_a,
        ids=ids,
        guardians=guardians,
        headers={name: _h(school, uid) for name, uid in ids.items()},
        today=today,
    )


async def _put(
    client: httpx.AsyncClient,
    w: World,
    section: str,
    subject: str,
    homework: str = "Secret homework",
    on: date | None = None,
) -> None:
    day = (on or w.today).isoformat()
    # Load the slot first, like the real page: expected is the entry as
    # loaded (null when empty), so edits here are never stale saves.
    listed = await client.get(
        N,
        headers=_h(w.school),
        params={
            "section_id": section,
            "subject_id": subject,
            "date_from": day,
            "date_to": day,
        },
    )
    assert listed.status_code == 200, listed.text
    items = listed.json()["items"]
    expected = None if not items else {k: items[0][k] for k in ("homework", "note", "due_date")}
    r = await client.put(
        N,
        headers=_h(w.school),
        json={
            "section_id": section,
            "subject_id": subject,
            "entry_date": day,
            "homework": homework,
            "expected": expected,
        },
    )
    assert r.status_code == 200, r.text


async def _queue(owner: AsyncEngine, school: School) -> list[Any]:
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        return list(
            (
                await conn.execute(
                    text(
                        "SELECT section_id, entry_date, recipient_user_id, state,"
                        " due_at, sent_at, send_count FROM diary_notifications"
                        " ORDER BY created_at, recipient_user_id"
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
    phones = {name: Phone.new() for name in ("parent_a", "parent_b")}
    async with _flags_on(owner_engine, a, "daily_diary", "parent_portal"):
        # Diary-only school (no attendance/live/chat/website/
        # announcements pair): the parent subscribe surface opens.
        await _subscribe(client, w, "parent_a", phones["parent_a"])
        await _subscribe(client, w, "parent_b", phones["parent_b"])

        # Section A today: only its parents queue — not section B /
        # far-branch parents, not inactive/left/unenrolled children,
        # not a guardian without the parent role, not a disabled
        # login, not a parent with no child. One row per login
        # (parent_a has two children in A, parent_ab one in A + B).
        await _put(client, w, w.sec_a, w.math)
        rows = await _queue(owner_engine, a)
        assert _names(w, rows) == {"parent_a", "parent_ab"}
        assert len(rows) == 2
        assert a.user_id not in {r.recipient_user_id for r in rows}  # author not rung
        # Cross-school: nothing queued there.
        assert await _queue(owner_engine, b) == []

        await _put(client, w, w.sec_b, w.math, homework="Section B secret")
        rows = await _queue(owner_engine, a)
        assert _names(w, _mine(w, rows, "parent_b")) == {"parent_b"}
        assert len(_mine(w, rows, "parent_b")) == 1

        # Delivery: subscribed section parents ring once, generic
        # payload, deep link to the parent diary; parent_ab (no
        # phone) ends no_phone, nobody else is rung.
        out = await deliver_all(app_engine, fake.transport())
        assert out["errors"] == 0 and out["sent"] == 2, out
        for _name, phone in phones.items():
            [got] = phone.received(fake)
            assert got["title"] == f"School {a.slug}"
            assert got["body"] == BODY
            assert got["url"] == "/parent/diary"
            blob = json.dumps(got)
            assert "Secret" not in blob and "Math" not in blob and "Ali" not in blob
        rows = await _queue(owner_engine, a)
        assert _names(w, rows, "sent") == {"parent_a", "parent_b"}
        assert _names(w, rows, "pending") == set()


async def test_multi_subject_coalesce_edit_and_yesterday(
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
    async with _flags_on(owner_engine, a, "daily_diary", "parent_portal"):
        await _subscribe(client, w, "parent_a", phone)
        # Three subjects + an edit the same day: one queue row.
        await _put(client, w, w.sec_a, w.math)
        await _put(client, w, w.sec_a, w.english)
        await _put(client, w, w.sec_a, w.urdu)
        await _put(client, w, w.sec_a, w.math, homework="Edited secret")
        mine = _mine(w, await _queue(owner_engine, a), "parent_a")
        assert len(mine) == 1 and mine[0].state == "pending"

        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 1 and len(phone.received(fake)) == 1

        # Editing after the ring never re-rings that section-day.
        await _put(client, w, w.sec_a, w.english, homework="Edited again")
        await _put(client, w, w.sec_a, w.math, homework="Edited thrice")
        mine = _mine(w, await _queue(owner_engine, a), "parent_a")
        assert len(mine) == 1 and mine[0].state == "sent"
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 0 and len(phone.received(fake)) == 1

        # A yesterday-dated entry (the oldest the PUT allows) still
        # notifies — parents may be learning of it first — as its
        # own row, held only by the 10-minute ring cap.
        await _put(client, w, w.sec_a, w.math, on=w.today - timedelta(days=1))
        mine = _mine(w, await _queue(owner_engine, a), "parent_a")
        assert len(mine) == 2
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 0 and len(phone.received(fake)) == 1  # capped, not dropped
        await _sql(
            owner_engine,
            a,
            "UPDATE diary_notifications SET sent_at = now() - make_interval(mins => 11)"
            " WHERE state = 'sent'",
        )
        await _sql(
            owner_engine,
            a,
            "UPDATE diary_notifications SET due_at = now() WHERE state = 'pending'",
        )
        out = await deliver_all(app_engine, fake.transport())
        assert len(phone.received(fake)) == 2


async def test_flood_cap_and_lifetime_cap(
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
    async with _flags_on(owner_engine, a, "daily_diary", "parent_portal"):
        await _subscribe(client, w, "parent_ab", phone)
        await _put(client, w, w.sec_a, w.math)
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 1 and len(phone.received(fake)) == 1
        [sent] = [r for r in _mine(w, await _queue(owner_engine, a), "parent_ab") if r.sent_at]
        assert sent.sent_at is not None

        # Second section minutes later: capped, pending due at
        # sent_at + 10m; more subjects/edits there coalesce onto
        # the same row without pushing the due time out.
        await _put(client, w, w.sec_b, w.math)
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 0 and len(phone.received(fake)) == 1
        await _put(client, w, w.sec_b, w.english)
        await _put(client, w, w.sec_b, w.math, homework="Edited secret")
        pending = [
            r for r in _mine(w, await _queue(owner_engine, a), "parent_ab") if r.state == "pending"
        ]
        assert len(pending) == 1
        assert pending[0].due_at == sent.sent_at + timedelta(minutes=10)

        # Window passes: the delayed row rings once.
        await _sql(
            owner_engine,
            a,
            "UPDATE diary_notifications SET sent_at = now() - make_interval(mins => 11)"
            " WHERE state = 'sent'",
        )
        await _sql(
            owner_engine,
            a,
            "UPDATE diary_notifications SET due_at = now() WHERE state = 'pending'",
        )
        out = await deliver_all(app_engine, fake.transport())
        assert len(phone.received(fake)) == 2

        # Lifetime cap: a row that already attempted MAX_SENDS sends
        # fails closed instead of ringing again.
        await _put(client, w, w.sec_a, w.math, on=w.today - timedelta(days=1))
        await _sql(
            owner_engine,
            a,
            "UPDATE diary_notifications SET send_count = 3"
            " WHERE state = 'pending' AND recipient_user_id = :u",
            u=w.ids["parent_ab"],
        )
        await _sql(
            owner_engine,
            a,
            "UPDATE diary_notifications SET sent_at = now() - make_interval(mins => 11)"
            " WHERE state = 'sent'",
        )
        out = await deliver_all(app_engine, fake.transport())
        assert len(phone.received(fake)) == 2
        states = [r.state for r in _mine(w, await _queue(owner_engine, a), "parent_ab")]
        assert "failed" in states and "pending" not in states


async def test_revoked_eligibility_and_off_switches_drop_at_send(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    app_engine: AsyncEngine,
    two_schools: tuple[School, School],
    fake: FakePush,  # noqa: F811 (fixture)
    vapid_key: Any,  # noqa: F811 (fixture)
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    phone, phone_b = Phone.new(), Phone.new()
    async with _flags_on(owner_engine, a, "daily_diary", "parent_portal"):
        await _subscribe(client, w, "parent_a", phone)
        await _subscribe(client, w, "parent_b", phone_b)

        # Guardian link removed between queue and send: no ring.
        await _put(client, w, w.sec_a, w.math)
        await _sql(
            owner_engine,
            a,
            "DELETE FROM student_guardians WHERE guardian_id = :g",
            g=w.guardians["parent_a"],
        )
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 0 and phone.received(fake) == []
        assert _names(w, await _queue(owner_engine, a), "skipped") >= {"parent_a"}

        # Link restored + an edit requeues the row; flag off at send
        # drops it again.
        await _sql(
            owner_engine,
            a,
            "INSERT INTO student_guardians (student_id, guardian_id) VALUES (:s, :g)",
            s=w.child_a,
            g=w.guardians["parent_a"],
        )
        await _put(client, w, w.sec_a, w.math, homework="Edited secret")
        assert "parent_a" in _names(w, await _queue(owner_engine, a))
        await _set_flag_stage(owner_engine, "daily_diary", "off")
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 0 and phone.received(fake) == []
        await _set_flag_stage(owner_engine, "daily_diary", "pilot")

        # Portal off at send drops it too (edit requeues first).
        await _put(client, w, w.sec_a, w.english)
        assert "parent_a" in _names(w, await _queue(owner_engine, a))
        await _set_flag_stage(owner_engine, "parent_portal", "off")
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 0 and phone.received(fake) == []
        await _set_flag_stage(owner_engine, "parent_portal", "pilot")

        # Module off at send drops it too.
        await _put(client, w, w.sec_a, w.urdu)
        assert "parent_a" in _names(w, await _queue(owner_engine, a))
        await _sql(
            owner_engine,
            a,
            "UPDATE tenant_modules SET enabled = false WHERE module_key = 'diary'",
        )
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 0 and phone.received(fake) == []
        await _sql(
            owner_engine,
            a,
            "UPDATE tenant_modules SET enabled = true WHERE module_key = 'diary'",
        )

        # Phone on a stale token version (password changed since
        # subscribing) is not rung.
        await _put(client, w, w.sec_b, w.math)
        await _sql(
            owner_engine, a, "UPDATE users SET token_version = 1 WHERE id = :u", u=w.ids["parent_b"]
        )
        out = await deliver_all(app_engine, fake.transport())
        assert phone_b.received(fake) == []
        assert "parent_b" in _names(w, await _queue(owner_engine, a), "no_phone")


async def test_portal_off_queues_nothing_and_flag_off_refuses_write(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    vapid_key: Any,  # noqa: F811 (fixture)
) -> None:
    """Without parent_portal parents cannot read the diary, so they
    are not queued and cannot subscribe; with the diary flag off the
    write itself is refused and queues nothing."""
    a, _ = two_schools
    w = await _world(owner_engine, a)
    # Flag off (migration default): write refused, queue empty.
    r = await client.put(
        N,
        headers=_h(a),
        json={
            "section_id": w.sec_a,
            "subject_id": w.math,
            "entry_date": w.today.isoformat(),
            "homework": "Secret homework",
            "expected": None,
        },
    )
    assert r.status_code == 403, r.text
    assert await _queue(owner_engine, a) == []

    async with _flags_on(owner_engine, a, "daily_diary"):
        r = await client.get(PA, headers=w.headers["parent_a"])
        assert r.status_code == 200 and r.json()["enabled"] is False, r.text
        r = await client.put(f"{PA}/phone", headers=w.headers["parent_a"], json=Phone.new().body())
        assert r.status_code == 403
        # The entry writes fine for the office, but no parent queues.
        await _put(client, w, w.sec_a, w.math)
        assert await _queue(owner_engine, a) == []
