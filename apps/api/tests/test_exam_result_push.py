"""Exam result push: publishing rings exactly the result's parents.

Guardian-linked parents of active students enrolled in the exam's
session whose section sat papers in the exam (the parent exams
screen's targeting), coalesced per exam + parent so publish cycles
ring once, generic payload, at most one ring per parent per
10 minutes. Exams-only school: the pair opens the parent subscribe
surface.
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

from app.modules.exams.notifications import BODY, deliver_all, purge_old
from tests.conftest import TEST_USER_ID, School, set_context
from tests.test_announcements import _sql
from tests.test_attendance_alerts import FakePush, Phone, fake, vapid_key  # noqa: F401
from tests.test_attendance_api import _flags_on, _h, _one, _user

pytestmark = pytest.mark.anyio

N = "/api/v1/exams"
PA = "/api/v1/parent/alerts"


@dataclass
class World:
    school: School
    session: str
    sec_a: str
    sec_b: str
    far_sec: str
    math: str
    child_a: str
    ids: dict[str, UUID]
    guardians: dict[str, UUID]
    headers: dict[str, dict[str, str]]


async def _world(owner: AsyncEngine, school: School) -> World:
    b0, b1 = school.branch_ids
    ids: dict[str, UUID] = {}
    guardians: dict[str, UUID] = {}
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        await conn.execute(
            text(
                "INSERT INTO tenant_modules (tenant_id, module_key, enabled)"
                " VALUES (:t, 'exams', true) ON CONFLICT DO NOTHING"
            ),
            {"t": school.id},
        )
        session = await _one(conn, "SELECT id FROM academic_sessions WHERE is_current")
        old_session = await _one(
            conn,
            "INSERT INTO academic_sessions (name, starts_on, ends_on, is_current)"
            " VALUES ('2025-26', '2025-04-01', '2026-03-31', false) RETURNING id",
        )
        cls = await _one(
            conn, "INSERT INTO classes (branch_id, name) VALUES (:b, 'Grade 5') RETURNING id", b=b0
        )
        far_cls = await _one(
            conn, "INSERT INTO classes (branch_id, name) VALUES (:b, 'Grade 5') RETURNING id", b=b1
        )
        math = await _one(conn, "INSERT INTO subjects (name) VALUES ('Math') RETURNING id")
        for class_id in (cls, far_cls):
            await conn.execute(
                text("INSERT INTO class_subjects (class_id, subject_id) VALUES (:c, :s)"),
                {"c": class_id, "s": math},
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
            session_id: UUID | None = None,
        ) -> str:
            family = await _one(
                conn, "INSERT INTO families (family_no) VALUES (:n) RETURNING id", n=f"F-{no}"
            )
            student = await _one(
                conn,
                "INSERT INTO students (branch_id, admission_no, family_id, first_name, status)"
                " VALUES (:b, :no, :f, 'Zainab', :st) RETURNING id",
                b=branch,
                no=no,
                f=family,
                st=student_status,
            )
            if section is not None:
                await conn.execute(
                    text(
                        "INSERT INTO enrollments (student_id, session_id, section_id, status)"
                        " VALUES (:s, :ses, :sec, :st)"
                    ),
                    {
                        "s": student,
                        "ses": session_id or session,
                        "sec": section,
                        "st": enrollment_status,
                    },
                )
            return str(student)

        child_a = await child(b0, sec_a, "A-1")
        child_a2 = await child(b0, sec_a, "A-2")  # sibling in the same section
        child_b = await child(b0, sec_b, "B-1")
        child_far = await child(b1, far_sec, "F-1")
        child_inactive = await child(b0, sec_a, "A-3", student_status="inactive")
        child_left = await child(b0, sec_a, "A-4", enrollment_status="left")
        child_unenrolled = await child(b0, None, "A-5")
        child_old = await child(b0, sec_a, "A-6", session_id=old_session)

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
        await parent("parent_old_session", [child_old])
        await parent("guardian_no_role", [child_a], role="student")
        await parent("parent_disabled", [child_a])
        await conn.execute(
            text("UPDATE users SET status = 'disabled' WHERE id = :u"),
            {"u": ids["parent_disabled"]},
        )
        await parent("parent_temp_expired", [child_a])
        await conn.execute(
            text(
                "UPDATE users SET temp_password_expires_at = now() - interval '1 day' WHERE id = :u"
            ),
            {"u": ids["parent_temp_expired"]},
        )
    return World(
        school=school,
        session=str(session),
        sec_a=str(sec_a),
        sec_b=str(sec_b),
        far_sec=str(far_sec),
        math=str(math),
        child_a=child_a,
        ids=ids,
        guardians=guardians,
        headers={name: _h(school, uid) for name, uid in ids.items()},
    )


async def _exam(client: httpx.AsyncClient, w: World, name: str, sections: list[str]) -> str:
    r = await client.post(N, headers=_h(w.school), json={"session_id": w.session, "name": name})
    assert r.status_code == 201, r.text
    exam_id = r.json()["id"]
    for section in sections:
        r = await client.post(
            f"{N}/{exam_id}/papers",
            headers=_h(w.school),
            json={
                "section_id": section,
                "subject_id": w.math,
                "exam_date": "2026-12-10",
                "start_time": "09:00",
                "end_time": "12:00",
                "total_marks": 100,
                "pass_marks": 40,
            },
        )
        assert r.status_code == 201, r.text
    return str(exam_id)


async def _publish(client: httpx.AsyncClient, w: World, exam_id: str) -> None:
    r = await client.post(f"{N}/{exam_id}/publish", headers=_h(w.school))
    assert r.status_code == 200 and r.json()["is_published"] is True, r.text


async def _unpublish(client: httpx.AsyncClient, w: World, exam_id: str) -> None:
    r = await client.post(f"{N}/{exam_id}/unpublish", headers=_h(w.school))
    assert r.status_code == 200 and r.json()["is_published"] is False, r.text


async def _cycle(client: httpx.AsyncClient, w: World, exam_id: str) -> None:
    """Unpublish + republish: the only requeue path (publish alone is a no-op)."""
    await _unpublish(client, w, exam_id)
    await _publish(client, w, exam_id)


async def _queue(owner: AsyncEngine, school: School) -> list[Any]:
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        return list(
            (
                await conn.execute(
                    text(
                        "SELECT exam_id, recipient_user_id, state, due_at, sent_at, send_count"
                        " FROM exam_result_notifications ORDER BY created_at, recipient_user_id"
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


async def test_targeting_matrix_noop_and_generic_payload(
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
    async with _flags_on(owner_engine, a, "exams_results", "parent_portal"):
        # Exams-only school (no attendance/live/chat/website/
        # announcements/diary pair): the parent subscribe surface opens.
        await _subscribe(client, w, "parent_a", phones["parent_a"])
        await _subscribe(client, w, "parent_b", phones["parent_b"])

        # Papers for section A only: only its parents queue — not
        # section B / far-branch parents (their sections sat no
        # papers), not inactive/left/unenrolled/old-session
        # children, not a guardian without the parent role, not a
        # disabled or temp-password-expired login, not a parent with
        # no child. One row per login (parent_a has two children in
        # A, parent_ab one in A + B).
        exam_a = await _exam(client, w, "SecretTermXYZ", [w.sec_a])
        await _publish(client, w, exam_a)
        rows = await _queue(owner_engine, a)
        assert _names(w, rows) == {"parent_a", "parent_ab"}
        assert len(rows) == 2
        assert a.user_id not in {r.recipient_user_id for r in rows}  # publisher not rung
        # Cross-school: nothing queued there.
        assert await _queue(owner_engine, b) == []

        # Publishing again is a no-op: queues nothing, due times kept.
        due_before = {r.recipient_user_id: r.due_at for r in rows}
        await _publish(client, w, exam_a)
        rows = await _queue(owner_engine, a)
        assert len(rows) == 2
        assert {r.recipient_user_id: r.due_at for r in rows} == due_before

        # Delivery: the subscribed section-A parent rings once with
        # the generic payload; parent_ab (no phone) ends no_phone,
        # parent_b is not rung for an exam their section never sat.
        out = await deliver_all(app_engine, fake.transport())
        assert out["errors"] == 0 and out["sent"] == 1, out
        [got] = phones["parent_a"].received(fake)
        assert got["title"] == f"School {a.slug}"
        assert got["body"] == BODY
        assert got["url"] == "/parent/exams"
        blob = json.dumps(got)
        assert "SecretTermXYZ" not in blob and "Zainab" not in blob and "Math" not in blob
        assert phones["parent_b"].received(fake) == []
        rows = await _queue(owner_engine, a)
        assert _names(w, rows, "sent") == {"parent_a"}
        assert _names(w, rows, "no_phone") == {"parent_ab"}

        # No-op publish after the ring still queues/rings nothing.
        await _publish(client, w, exam_a)
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 0 and len(phones["parent_a"].received(fake)) == 1

        # A second exam whose papers are section B's rings section
        # B's parents instead: the sat-papers section is the audience.
        exam_b = await _exam(client, w, "SecretTermB", [w.sec_b])
        await _publish(client, w, exam_b)
        rows = [r for r in await _queue(owner_engine, a) if str(r.exam_id) == exam_b]
        assert _names(w, rows) == {"parent_b", "parent_ab"}
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 1, out
        [got_b] = phones["parent_b"].received(fake)
        assert got_b["body"] == BODY and got_b["url"] == "/parent/exams"
        assert "SecretTermB" not in json.dumps(got_b)


async def test_unpublish_drop_republish_and_delete_cancel(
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
    async with _flags_on(owner_engine, a, "exams_results", "parent_portal"):
        await _subscribe(client, w, "parent_a", phone)
        exam = await _exam(client, w, "SecretTermXYZ", [w.sec_a])

        # Unpublish before send: the queued row drops, no ring.
        await _publish(client, w, exam)
        await _unpublish(client, w, exam)
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 0 and phone.received(fake) == []
        assert "parent_a" in _names(w, await _queue(owner_engine, a), "skipped")

        # Republish requeues the dropped row; it rings once.
        await _publish(client, w, exam)
        assert "parent_a" in _names(w, await _queue(owner_engine, a))
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 1 and len(phone.received(fake)) == 1

        # Unpublish (fix marks) + republish never re-rings a parent
        # already rung for this exam: one row, still sent.
        await _cycle(client, w, exam)
        mine = _mine(w, await _queue(owner_engine, a), "parent_a")
        assert len(mine) == 1 and mine[0].state == "sent"
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 0 and len(phone.received(fake)) == 1

        # Pending coalesce: publish, unpublish, republish before any
        # send keeps one pending row with its original due time.
        exam2 = await _exam(client, w, "Second", [w.sec_a])
        await _publish(client, w, exam2)
        [pending] = [
            r for r in _mine(w, await _queue(owner_engine, a), "parent_a") if r.state == "pending"
        ]
        await _cycle(client, w, exam2)
        [again] = [
            r for r in _mine(w, await _queue(owner_engine, a), "parent_a") if r.state == "pending"
        ]
        assert again.exam_id == pending.exam_id and again.due_at == pending.due_at

        # Expiry: due more than 3 days ago never rings; a republish
        # cycle requeues it (here the 10-minute cap then holds it).
        await _sql(
            owner_engine,
            a,
            "UPDATE exam_result_notifications SET due_at = now() - interval '4 days'"
            " WHERE state = 'pending'",
        )
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 0 and len(phone.received(fake)) == 1
        assert "parent_a" in _names(w, await _queue(owner_engine, a), "expired")
        await _cycle(client, w, exam2)
        assert "parent_a" in _names(w, await _queue(owner_engine, a))

        # Delete (unpublished first) cancels pending rows and nulls
        # the link instead of FK-blocking; sent rows stay as anchor.
        await _unpublish(client, w, exam2)
        r = await client.delete(f"{N}/{exam2}", headers=_h(a))
        assert r.status_code == 204, r.text
        rows = _mine(w, await _queue(owner_engine, a), "parent_a")
        assert {r.state for r in rows} == {"sent", "skipped"}
        assert [r.exam_id for r in rows if r.state == "skipped"] == [None]
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 0 and len(phone.received(fake)) == 1

        # Nightly purge removes only rows due long ago.
        await _sql(
            owner_engine,
            a,
            "UPDATE exam_result_notifications SET due_at = now() - interval '91 days'"
            " WHERE exam_id IS NULL",
        )
        assert await purge_old(app_engine) >= 1
        rows = _mine(w, await _queue(owner_engine, a), "parent_a")
        assert [r.state for r in rows] == ["sent"]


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
    async with _flags_on(owner_engine, a, "exams_results", "parent_portal"):
        await _subscribe(client, w, "parent_a", phone)

        # Two exams published together coalesce in-batch: one ring,
        # the older row skipped, the newest sent.
        exam1 = await _exam(client, w, "One", [w.sec_a])
        exam2 = await _exam(client, w, "Two", [w.sec_a])
        await _publish(client, w, exam1)
        await _publish(client, w, exam2)
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 1 and len(phone.received(fake)) == 1
        mine = _mine(w, await _queue(owner_engine, a), "parent_a")
        assert {r.state for r in mine} == {"sent", "skipped"}
        [sent] = [r for r in mine if r.state == "sent"]
        assert sent.sent_at is not None

        # A third exam minutes later is capped: pending, due exactly
        # at sent_at + 10m; an unpublish/republish cycle coalesces
        # onto the same row without pushing the due time out.
        exam3 = await _exam(client, w, "Three", [w.sec_a])
        await _publish(client, w, exam3)
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 0 and len(phone.received(fake)) == 1
        await _cycle(client, w, exam3)
        [pending] = [
            r for r in _mine(w, await _queue(owner_engine, a), "parent_a") if r.state == "pending"
        ]
        assert pending.due_at == sent.sent_at + timedelta(minutes=10)

        # Window passes: the delayed row rings once.
        await _sql(
            owner_engine,
            a,
            "UPDATE exam_result_notifications SET sent_at = now() - make_interval(mins => 11)"
            " WHERE state = 'sent'",
        )
        await _sql(
            owner_engine,
            a,
            "UPDATE exam_result_notifications SET due_at = now() WHERE state = 'pending'",
        )
        out = await deliver_all(app_engine, fake.transport())
        assert len(phone.received(fake)) == 2

        # Lifetime send_count is kept across an unpublish/republish
        # requeue: a row that already attempted 2 sends rings once
        # more and lands on 3, never reset.
        exam4 = await _exam(client, w, "Four", [w.sec_a])
        await _publish(client, w, exam4)
        await _sql(
            owner_engine,
            a,
            "UPDATE exam_result_notifications SET state = 'skipped', send_count = 2"
            " WHERE exam_id = :e AND recipient_user_id = :u",
            e=exam4,
            u=w.ids["parent_a"],
        )
        await _cycle(client, w, exam4)
        [pending] = [
            r for r in _mine(w, await _queue(owner_engine, a), "parent_a") if r.state == "pending"
        ]
        assert pending.send_count == 2
        await _sql(
            owner_engine,
            a,
            "UPDATE exam_result_notifications SET sent_at = now() - make_interval(mins => 11)"
            " WHERE state = 'sent'",
        )
        out = await deliver_all(app_engine, fake.transport())
        assert len(phone.received(fake)) == 3
        [row4] = [
            r
            for r in await _queue(owner_engine, a)
            if str(r.exam_id) == exam4 and r.recipient_user_id == w.ids["parent_a"]
        ]
        assert row4.state == "sent" and row4.send_count == 3

        # A row at the lifetime cap fails closed, and a republish
        # cycle cannot requeue it past the cap.
        exam5 = await _exam(client, w, "Five", [w.sec_a])
        await _publish(client, w, exam5)
        await _sql(
            owner_engine,
            a,
            "UPDATE exam_result_notifications SET send_count = 3"
            " WHERE exam_id = :e AND recipient_user_id = :u",
            e=exam5,
            u=w.ids["parent_a"],
        )
        await _sql(
            owner_engine,
            a,
            "UPDATE exam_result_notifications SET sent_at = now() - make_interval(mins => 11)"
            " WHERE state = 'sent'",
        )
        out = await deliver_all(app_engine, fake.transport())
        assert len(phone.received(fake)) == 3
        await _cycle(client, w, exam5)
        [row5] = [
            r
            for r in await _queue(owner_engine, a)
            if str(r.exam_id) == exam5 and r.recipient_user_id == w.ids["parent_a"]
        ]
        assert row5.state == "failed" and row5.send_count == 3
        out = await deliver_all(app_engine, fake.transport())
        assert len(phone.received(fake)) == 3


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
    phone = Phone.new()
    async with _flags_on(owner_engine, a, "exams_results", "parent_portal"):
        await _subscribe(client, w, "parent_a", phone)
        exam = await _exam(client, w, "SecretTermXYZ", [w.sec_a])

        async def dropped(state: str = "skipped") -> None:
            out = await deliver_all(app_engine, fake.transport())
            assert out["sent"] == 0 and phone.received(fake) == []
            assert "parent_a" in _names(w, await _queue(owner_engine, a), state)

        # Guardian link removed between queue and send: no ring.
        await _publish(client, w, exam)
        await _sql(
            owner_engine,
            a,
            "DELETE FROM student_guardians WHERE guardian_id = :g",
            g=w.guardians["parent_a"],
        )
        await dropped()

        # Link restored + a publish cycle requeues; flag off at send
        # drops it again.
        await _sql(
            owner_engine,
            a,
            "INSERT INTO student_guardians (student_id, guardian_id) VALUES (:s, :g)",
            s=w.child_a,
            g=w.guardians["parent_a"],
        )
        await _cycle(client, w, exam)
        assert "parent_a" in _names(w, await _queue(owner_engine, a))
        await _set_flag_stage(owner_engine, "exams_results", "off")
        await dropped()
        await _set_flag_stage(owner_engine, "exams_results", "pilot")

        # Portal off at send drops it too (cycle requeues first).
        await _cycle(client, w, exam)
        assert "parent_a" in _names(w, await _queue(owner_engine, a))
        await _set_flag_stage(owner_engine, "parent_portal", "off")
        await dropped()
        await _set_flag_stage(owner_engine, "parent_portal", "pilot")

        # Module off at send drops it too.
        await _cycle(client, w, exam)
        await _sql(
            owner_engine,
            a,
            "UPDATE tenant_modules SET enabled = false WHERE module_key = 'exams'",
        )
        await dropped()
        await _sql(
            owner_engine,
            a,
            "UPDATE tenant_modules SET enabled = true WHERE module_key = 'exams'",
        )

        # School suspended at send drops it too.
        await _cycle(client, w, exam)
        await _sql(owner_engine, a, "UPDATE tenants SET status = 'suspended' WHERE id = :t", t=a.id)
        await dropped()
        await _sql(owner_engine, a, "UPDATE tenants SET status = 'active' WHERE id = :t", t=a.id)

        # Parent role removed at send drops it too.
        await _cycle(client, w, exam)
        await _sql(
            owner_engine,
            a,
            "DELETE FROM user_roles WHERE user_id = :u AND role_id IN"
            " (SELECT id FROM roles WHERE key = 'parent')",
            u=w.ids["parent_a"],
        )
        await dropped()

        # Phone on a stale token version (password changed since
        # subscribing) is not rung. Role restored, cycle requeues.
        await _sql(
            owner_engine,
            a,
            "INSERT INTO user_roles (user_id, role_id)"
            " SELECT :u, id FROM roles WHERE key = 'parent'",
            u=w.ids["parent_a"],
        )
        await _cycle(client, w, exam)
        assert "parent_a" in _names(w, await _queue(owner_engine, a))
        await _sql(
            owner_engine, a, "UPDATE users SET token_version = 1 WHERE id = :u", u=w.ids["parent_a"]
        )
        await dropped(state="no_phone")


async def test_portal_off_queues_nothing_and_flag_off_refuses_publish(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    vapid_key: Any,  # noqa: F811 (fixture)
) -> None:
    """Without parent_portal parents cannot read results, so they
    are not queued and cannot subscribe; with the exams flag off
    the exam routes themselves are refused and queue nothing."""
    a, _ = two_schools
    w = await _world(owner_engine, a)
    # Flag off (migration default): create refused, queue empty.
    r = await client.post(N, headers=_h(a), json={"session_id": w.session, "name": "Term"})
    assert r.status_code == 403, r.text
    assert await _queue(owner_engine, a) == []

    async with _flags_on(owner_engine, a, "exams_results"):
        r = await client.get(PA, headers=w.headers["parent_a"])
        assert r.status_code == 200 and r.json()["enabled"] is False, r.text
        r = await client.put(f"{PA}/phone", headers=w.headers["parent_a"], json=Phone.new().body())
        assert r.status_code == 403
        # The exam publishes fine for the office, but no parent queues.
        exam = await _exam(client, w, "Term", [w.sec_a])
        await _publish(client, w, exam)
        assert await _queue(owner_engine, a) == []

    # The exams_results pilot row for this school already exists from
    # the block above (only its stage was restored), so re-pilot by
    # stage instead of re-entering _flags_on for the same key.
    async with _flags_on(owner_engine, a, "parent_portal"):
        await _set_flag_stage(owner_engine, "exams_results", "pilot")
        try:
            # Exams-only pair + portal: subscribing opens. The earlier
            # publish does not retro-queue; an unpublish/republish cycle
            # queues the now-eligible parents.
            await _subscribe(client, w, "parent_a", Phone.new())
            assert await _queue(owner_engine, a) == []
            await _cycle(client, w, exam)
            assert _names(w, await _queue(owner_engine, a)) == {"parent_a", "parent_ab"}
        finally:
            await _set_flag_stage(owner_engine, "exams_results", "off")
