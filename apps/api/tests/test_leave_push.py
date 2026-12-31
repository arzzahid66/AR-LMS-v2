"""Leave request push: submit rings deciders, decision rings guardians.

Requested rows go to exactly who may decide the request (leave.py:
attendance.manage over the child's current section as class teacher
or academics.manage office in its branch, never the child's own
guardian); decided rows go to the child's guardian parents.
Coalesced per request + recipient + kind, generic payload, at most
one ring per recipient per 10 minutes across both kinds.
Leave-only school: the pair opens both subscribe surfaces.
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

from app.core.rbac import grant_role
from app.modules.attendance.notifications import BODIES, deliver_all, purge_old
from tests.conftest import TEST_USER_ID, School, set_context
from tests.test_announcements import _sql
from tests.test_attendance_alerts import FakePush, Phone, fake, vapid_key  # noqa: F401
from tests.test_attendance_api import _flags_on, _h, _one, _user

pytestmark = pytest.mark.anyio

L = "/api/v1/attendance/leave-requests"
PA = "/api/v1/parent/alerts"
SA = "/api/v1/staff/alerts"
REASON = "SecretReasonXYZ"


@dataclass
class World:
    school: School
    ids: dict[str, UUID]
    guardians: dict[str, UUID]
    children: dict[str, str]
    headers: dict[str, dict[str, str]]


async def _world(owner: AsyncEngine, school: School) -> World:
    b0, b1 = school.branch_ids
    ids: dict[str, UUID] = {"admin": school.user_id}
    guardians: dict[str, UUID] = {}
    children: dict[str, str] = {}
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        await conn.execute(
            text(
                "INSERT INTO tenant_modules (tenant_id, module_key, enabled)"
                " VALUES (:t, 'attendance', true) ON CONFLICT DO NOTHING"
            ),
            {"t": school.id},
        )
        session = await _one(conn, "SELECT id FROM academic_sessions WHERE is_current")
        cls = await _one(
            conn, "INSERT INTO classes (branch_id, name) VALUES (:b, 'Grade 5') RETURNING id", b=b0
        )
        far_cls = await _one(
            conn, "INSERT INTO classes (branch_id, name) VALUES (:b, 'Grade 5') RETURNING id", b=b1
        )
        sections = {}
        for name, class_id in (("a", cls), ("b", cls), ("c", cls), ("far", far_cls)):
            sections[name] = await _one(
                conn,
                "INSERT INTO sections (class_id, name) VALUES (:c, :n) RETURNING id",
                c=class_id,
                n=name.upper(),
            )

        async def child(name: str, branch: UUID, section: UUID) -> None:
            family = await _one(
                conn, "INSERT INTO families (family_no) VALUES (:n) RETURNING id", n=f"F-{name}"
            )
            student = await _one(
                conn,
                "INSERT INTO students (branch_id, admission_no, family_id, first_name)"
                " VALUES (:b, :no, :f, 'Zainab') RETURNING id",
                b=branch,
                no=name,
                f=family,
            )
            await conn.execute(
                text(
                    "INSERT INTO enrollments (student_id, session_id, section_id)"
                    " VALUES (:s, :ses, :sec)"
                ),
                {"s": student, "ses": session, "sec": section},
            )
            children[name] = str(student)

        await child("child_a", b0, sections["a"])
        await child("child_b", b0, sections["b"])
        await child("child_c", b0, sections["c"])
        await child("child_far", b1, sections["far"])

        async def staff_user(
            name: str,
            role: str,
            branch: UUID,
            *,
            section: str | None = None,
            cnic: str | None = None,
            status: str = "active",
        ) -> None:
            uid = await _user(conn, role, branch)
            ids[name] = uid
            staff = await _one(
                conn,
                "INSERT INTO staff (user_id, branch_id, employee_no, name, cnic, status)"
                " VALUES (:u, :b, :e, 'Staff', :cnic, :st) RETURNING id",
                u=uid,
                b=branch,
                e=name,
                cnic=cnic,
                st=status,
            )
            if section is not None:
                await conn.execute(
                    text("UPDATE sections SET class_teacher_id = :t WHERE id = :s"),
                    {"t": staff, "s": sections[section]},
                )

        # Office deciders: no staff record (admin/principal logins).
        ids["principal"] = await _user(conn, "principal")
        ids["office_b0"] = await _user(conn, "principal", b0)
        ids["office_far"] = await _user(conn, "principal", b1)
        ids["office_disabled"] = await _user(conn, "principal")
        await conn.execute(
            text("UPDATE users SET status = 'disabled' WHERE id = :u"),
            {"u": ids["office_disabled"]},
        )
        ids["office_temp"] = await _user(conn, "principal")
        await conn.execute(
            text(
                "UPDATE users SET temp_password_expires_at = now() - interval '1 day' WHERE id = :u"
            ),
            {"u": ids["office_temp"]},
        )
        # Class teachers decide their own section; teacher_b may not
        # decide section A (attendance.manage, but no office scope).
        await staff_user("teacher_a", "teacher", b0, section="a")
        await staff_user("teacher_b", "teacher", b0, section="b")
        # Class teacher of C whose staff CNIC matches child_c's
        # guardian: the own-child rule bars them from deciding.
        await staff_user("own_teacher", "teacher", b0, section="c", cnic="35202-1234567-1")
        await staff_user("accountant_b0", "accountant", b0)

        async def parent(
            name: str,
            child_name: str | None,
            *,
            role: str = "parent",
            cnic: str | None = None,
        ) -> None:
            uid = await _user(conn, role)
            ids[name] = uid
            if child_name is None:
                return
            guardian = await _one(
                conn,
                "INSERT INTO guardians (family_id, user_id, first_name, relation, cnic)"
                " SELECT family_id, :u, 'Aslam', 'father', :cnic FROM students WHERE id = :s"
                " RETURNING id",
                u=uid,
                cnic=cnic,
                s=children[child_name],
            )
            guardians[name] = cast(UUID, guardian)
            await conn.execute(
                text("INSERT INTO student_guardians (student_id, guardian_id) VALUES (:s, :g)"),
                {"s": children[child_name], "g": guardian},
            )

        await parent("mum_a", "child_a")
        await parent("dad_a", "child_a")
        # Dad is also branch office: own-child rule still bars him
        # from deciding child_a, but he may decide other children.
        await grant_role(conn, ids["dad_a"], "principal", b0)
        await parent("parent_b", "child_b")
        await parent("parent_c", "child_c", cnic="3520212345671")
        await parent("parent_far", "child_far")
        await parent("guardian_no_role", "child_a", role="student")
        await parent("parent_disabled", "child_a")
        await conn.execute(
            text("UPDATE users SET status = 'disabled' WHERE id = :u"),
            {"u": ids["parent_disabled"]},
        )
        await parent("parent_none", None)
    return World(
        school=school,
        ids=ids,
        guardians=guardians,
        children=children,
        headers={name: _h(school, uid) for name, uid in ids.items()},
    )


async def _ask(
    client: httpx.AsyncClient, w: World, parent: str, child: str, offset: int
) -> dict[str, Any]:
    # School today (Asia/Karachi) via the parent list, so the asked
    # days are always inside the leave window.
    url = f"/api/v1/parent/children/{w.children[child]}/leave-requests"
    r = await client.get(url, headers=w.headers[parent])
    assert r.status_code == 200, r.text
    today = date.fromisoformat(r.json()["today"])
    day = today + timedelta(days=offset)
    r = await client.post(
        url,
        headers=w.headers[parent],
        json={"from_date": str(day), "to_date": str(day), "reason": REASON},
    )
    assert r.status_code == 201, r.text
    out: dict[str, Any] = r.json()
    return out


async def _decide(
    client: httpx.AsyncClient,
    w: World,
    request_id: str,
    version: int,
    decision: str = "approved",
    *,
    by: str = "admin",
) -> dict[str, Any]:
    r = await client.put(
        f"{L}/{request_id}/decision",
        headers=w.headers[by],
        json={
            "decision": decision,
            "note": "SecretNoteXYZ" if decision == "rejected" else None,
            "version": version,
        },
    )
    assert r.status_code == 200, r.text
    out: dict[str, Any] = r.json()
    return out


async def _queue(owner: AsyncEngine, school: School) -> list[Any]:
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        return list(
            (
                await conn.execute(
                    text(
                        "SELECT leave_request_id, recipient_user_id, kind, state, due_at,"
                        " sent_at, send_count FROM leave_notifications"
                        " ORDER BY created_at, recipient_user_id, kind"
                    )
                )
            ).all()
        )


def _names(
    w: World,
    rows: list[Any],
    *,
    kind: str | None = None,
    state: str = "pending",
    request_id: str | None = None,
) -> set[str]:
    by_id = {uid: name for name, uid in w.ids.items()}
    return {
        by_id[r.recipient_user_id]
        for r in rows
        if r.state == state
        and (kind is None or r.kind == kind)
        and (request_id is None or str(r.leave_request_id) == request_id)
        and r.recipient_user_id in by_id
    }


def _mine(w: World, rows: list[Any], name: str, kind: str | None = None) -> list[Any]:
    return [
        r for r in rows if r.recipient_user_id == w.ids[name] and (kind is None or r.kind == kind)
    ]


async def _subscribe(
    client: httpx.AsyncClient, w: World, name: str, phone: Phone, *, staff: bool = False
) -> None:
    base = SA if staff else PA
    r = await client.get(base, headers=w.headers[name])
    assert r.status_code == 200 and r.json()["enabled"] is True, (name, r.text)
    r = await client.put(f"{base}/phone", headers=w.headers[name], json=phone.body())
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
    phones = {name: Phone.new() for name in ("mum_a", "admin", "office_b0", "teacher_a")}
    async with _flags_on(owner_engine, a, "leave_requests", "parent_portal"):
        # Leave-only school (no attendance-alerts/live/chat/website/
        # announcements/diary/exams pair): both subscribe surfaces
        # open — parent by portal + pair, office deciders with no
        # staff record by the leave-office clause, teacher by staff.
        await _subscribe(client, w, "mum_a", phones["mum_a"])
        for name in ("admin", "office_b0", "teacher_a"):
            await _subscribe(client, w, name, phones[name], staff=True)

        # Submit for child_a (section A, branch 0): exactly its
        # deciders queue — school-wide admin/principal, branch
        # office, class teacher. Not dad (own child, though office),
        # not teacher_b (other section, no office), not far-branch
        # office, not accountant, not disabled/temp-expired, no parent.
        req = await _ask(client, w, "mum_a", "child_a", 1)
        rows = await _queue(owner_engine, a)
        assert _names(w, rows, kind="requested", request_id=req["id"]) == {
            "admin",
            "principal",
            "office_b0",
            "teacher_a",
        }
        assert len(rows) == 4
        assert await _queue(owner_engine, b) == []  # cross-school empty

        out = await deliver_all(app_engine, fake.transport())
        assert out["errors"] == 0 and out["sent"] == 3, out
        for name, url in (
            ("admin", "/admin/attendance/leave"),
            ("office_b0", "/admin/attendance/leave"),
            ("teacher_a", "/teacher/attendance/leave"),
        ):
            [got] = phones[name].received(fake)
            assert got["title"] == f"School {a.slug}"
            assert got["body"] == BODIES["requested"]
            assert got["url"] == url
            blob = json.dumps(got)
            assert "Zainab" not in blob and REASON not in blob
        assert phones["mum_a"].received(fake) == []
        rows = await _queue(owner_engine, a)
        assert _names(w, rows, kind="requested", state="sent") == {
            "admin",
            "office_b0",
            "teacher_a",
        }
        assert _names(w, rows, kind="requested", state="no_phone") == {"principal"}

        # Own-child by CNIC match: child_c's class teacher is barred.
        req_c = await _ask(client, w, "parent_c", "child_c", 1)
        rows = await _queue(owner_engine, a)
        assert _names(w, rows, kind="requested", request_id=req_c["id"]) == {
            "admin",
            "principal",
            "office_b0",
            "dad_a",  # branch office, and not this child's guardian
        }
        # Far branch: its own office, not branch-0 office/teacher.
        req_far = await _ask(client, w, "parent_far", "child_far", 1)
        rows = await _queue(owner_engine, a)
        assert _names(w, rows, kind="requested", request_id=req_far["id"]) == {
            "admin",
            "principal",
            "office_far",
        }


async def test_decision_rings_guardians_coalesce_and_withdraw_drops(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    app_engine: AsyncEngine,
    two_schools: tuple[School, School],
    fake: FakePush,  # noqa: F811 (fixture)
    vapid_key: Any,  # noqa: F811 (fixture)
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    phones = {name: Phone.new() for name in ("mum_a", "dad_a", "parent_b")}
    async with _flags_on(owner_engine, a, "leave_requests", "parent_portal"):
        for name, phone in phones.items():
            await _subscribe(client, w, name, phone)

        # Approve child_a: exactly the guardian parents queue — not
        # the no-role guardian, not the disabled parent, not office.
        req = await _ask(client, w, "mum_a", "child_a", 2)
        await _decide(client, w, req["id"], 1)
        rows = await _queue(owner_engine, a)
        assert _names(w, rows, kind="decided", request_id=req["id"]) == {"mum_a", "dad_a"}

        # A second approved request withdrawn before sending drops
        # its decided rows; the first rings both parents once.
        req2 = await _ask(client, w, "mum_a", "child_a", 5)
        await _decide(client, w, req2["id"], 1)
        r = await client.post(
            f"/api/v1/parent/children/{w.children['child_a']}/leave-requests/{req2['id']}/withdraw",
            headers=w.headers["mum_a"],
        )
        assert r.status_code == 200, r.text
        out = await deliver_all(app_engine, fake.transport())
        assert out["errors"] == 0 and out["sent"] == 2, out
        for name in ("mum_a", "dad_a"):
            [got] = phones[name].received(fake)
            assert got["body"] == BODIES["decided"]
            assert got["url"] == "/parent/attendance/leave"
            blob = json.dumps(got)
            assert "Zainab" not in blob and REASON not in blob
            assert "approved" not in blob and "rejected" not in blob
        rows = await _queue(owner_engine, a)
        assert _names(w, rows, kind="decided", state="sent", request_id=req["id"]) == {
            "mum_a",
            "dad_a",
        }
        assert _names(w, rows, kind="decided", state="skipped", request_id=req2["id"]) == {
            "mum_a",
            "dad_a",
        }
        # Requested rows for a decided/withdrawn request drop too.
        assert _names(w, rows, kind="requested", state="pending") == set()

        # Changing the decision after the ring never re-rings.
        await _decide(client, w, req["id"], 2, "rejected")
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 0
        assert len(phones["mum_a"].received(fake)) == 1

        # Changing it before sending coalesces: one pending row,
        # original due time, one ring with the generic body.
        req_b = await _ask(client, w, "parent_b", "child_b", 2)
        await _decide(client, w, req_b["id"], 1)
        [pending] = _mine(w, await _queue(owner_engine, a), "parent_b", "decided")
        await _decide(client, w, req_b["id"], 2, "rejected")
        [again] = _mine(w, await _queue(owner_engine, a), "parent_b", "decided")
        assert again.state == "pending" and again.due_at == pending.due_at
        out = await deliver_all(app_engine, fake.transport())
        assert len(phones["parent_b"].received(fake)) == 1
        assert phones["parent_b"].received(fake)[0]["body"] == BODIES["decided"]
        assert "SecretNoteXYZ" not in json.dumps(phones["parent_b"].received(fake))


async def test_flood_cap_cross_kind_coalesce_and_lifetime_cap(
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
    async with _flags_on(owner_engine, a, "leave_requests", "parent_portal"):
        # Dad rings as guardian (decided, child_a) and as branch
        # office (requested, child_b): both kinds due together ring
        # once, the other kind delayed — never coalesced away.
        await _subscribe(client, w, "dad_a", phone)
        req_a = await _ask(client, w, "mum_a", "child_a", 2)
        await _decide(client, w, req_a["id"], 1)
        await _ask(client, w, "parent_b", "child_b", 2)
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 1 and len(phone.received(fake)) == 1
        assert phone.received(fake)[0]["body"] == BODIES["requested"]  # newest
        [decided] = _mine(w, await _queue(owner_engine, a), "dad_a", "decided")
        assert decided.state == "pending"  # delayed, not dropped

        # Window passes: the delayed decided row rings.
        await _sql(
            owner_engine,
            a,
            "UPDATE leave_notifications SET sent_at = now() - make_interval(mins => 11)"
            " WHERE state = 'sent'",
        )
        await _sql(
            owner_engine,
            a,
            "UPDATE leave_notifications SET due_at = now() WHERE state = 'pending'"
            " AND recipient_user_id = :u",
            u=w.ids["dad_a"],
        )
        out = await deliver_all(app_engine, fake.transport())
        assert len(phone.received(fake)) == 2
        assert phone.received(fake)[1]["body"] == BODIES["decided"]

        # Two more requests together coalesce same-kind, and the
        # 10-minute cap holds the newest: exact due = sent_at + 10m.
        sent = max(
            (r for r in _mine(w, await _queue(owner_engine, a), "dad_a") if r.state == "sent"),
            key=lambda r: r.sent_at,
        )
        await _ask(client, w, "parent_b", "child_b", 4)
        await _ask(client, w, "parent_b", "child_b", 6)
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 0 and len(phone.received(fake)) == 2
        mine = _mine(w, await _queue(owner_engine, a), "dad_a", "requested")
        assert {r.state for r in mine} == {"sent", "skipped", "pending"}
        [pending] = [r for r in mine if r.state == "pending"]
        assert pending.due_at == sent.sent_at + timedelta(minutes=10)

        # Lifetime cap: a row at send_count 3 fails closed, and a
        # decision change cannot requeue a capped decided row.
        await _sql(
            owner_engine,
            a,
            "UPDATE leave_notifications SET send_count = 3 WHERE state = 'pending'"
            " AND recipient_user_id = :u",
            u=w.ids["dad_a"],
        )
        await _sql(
            owner_engine,
            a,
            "UPDATE leave_notifications SET sent_at = now() - make_interval(mins => 11),"
            " due_at = now() WHERE recipient_user_id = :u",
            u=w.ids["dad_a"],
        )
        out = await deliver_all(app_engine, fake.transport())
        assert len(phone.received(fake)) == 2
        [capped] = [
            r
            for r in _mine(w, await _queue(owner_engine, a), "dad_a", "requested")
            if r.send_count == 3
        ]
        assert capped.state == "failed"

        req_c = await _ask(client, w, "parent_c", "child_c", 2)
        await _decide(client, w, req_c["id"], 1)
        await _sql(
            owner_engine,
            a,
            "UPDATE leave_notifications SET state = 'skipped', send_count = 3"
            " WHERE kind = 'decided' AND leave_request_id = :r",
            r=req_c["id"],
        )
        await _decide(client, w, req_c["id"], 2, "rejected")
        [row_c] = [
            r
            for r in await _queue(owner_engine, a)
            if str(r.leave_request_id) == req_c["id"] and r.kind == "decided"
        ]
        assert row_c.state == "skipped" and row_c.send_count == 3

        # Expiry + nightly purge.
        await _sql(
            owner_engine,
            a,
            "UPDATE leave_notifications SET state = 'pending',"
            " due_at = now() - interval '4 days' WHERE leave_request_id = :r"
            " AND kind = 'decided'",
            r=req_c["id"],
        )
        out = await deliver_all(app_engine, fake.transport())
        [row_c] = [
            r
            for r in await _queue(owner_engine, a)
            if str(r.leave_request_id) == req_c["id"] and r.kind == "decided"
        ]
        assert row_c.state == "expired"
        await _sql(
            owner_engine,
            a,
            "UPDATE leave_notifications SET due_at = now() - interval '91 days'"
            " WHERE leave_request_id = :r AND kind = 'decided'",
            r=req_c["id"],
        )
        assert await purge_old(app_engine) >= 1
        assert [
            r
            for r in await _queue(owner_engine, a)
            if str(r.leave_request_id) == req_c["id"] and r.kind == "decided"
        ] == []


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
    phones = {name: Phone.new() for name in ("admin", "office_b0", "teacher_a", "mum_a")}
    async with _flags_on(owner_engine, a, "leave_requests", "parent_portal"):
        await _subscribe(client, w, "mum_a", phones["mum_a"])
        for name in ("admin", "office_b0", "teacher_a"):
            await _subscribe(client, w, name, phones[name], staff=True)

        # Permission removed between queue and send: office_b0 drops,
        # admin + class teacher still ring.
        req = await _ask(client, w, "mum_a", "child_a", 1)
        await _sql(
            owner_engine, a, "DELETE FROM user_roles WHERE user_id = :u", u=w.ids["office_b0"]
        )
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 2, out
        rows = await _queue(owner_engine, a)
        assert "office_b0" in _names(
            w, rows, kind="requested", state="skipped", request_id=req["id"]
        )
        assert phones["office_b0"].received(fake) == []

        # Flag off at send drops requested rows.
        req_b = await _ask(client, w, "parent_b", "child_b", 1)
        await _set_flag_stage(owner_engine, "leave_requests", "off")
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 0
        assert "admin" in _names(
            w,
            await _queue(owner_engine, a),
            kind="requested",
            state="skipped",
            request_id=req_b["id"],
        )
        await _set_flag_stage(owner_engine, "leave_requests", "pilot")

        # Portal off at send drops requested rows.
        req_c = await _ask(client, w, "parent_c", "child_c", 1)
        await _set_flag_stage(owner_engine, "parent_portal", "off")
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 0
        assert "admin" in _names(
            w,
            await _queue(owner_engine, a),
            kind="requested",
            state="skipped",
            request_id=req_c["id"],
        )
        await _set_flag_stage(owner_engine, "parent_portal", "pilot")

        # Module off at send drops requested rows.
        req_far = await _ask(client, w, "parent_far", "child_far", 1)
        await _sql(
            owner_engine,
            a,
            "UPDATE tenant_modules SET enabled = false WHERE module_key = 'attendance'",
        )
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 0
        assert "admin" in _names(
            w,
            await _queue(owner_engine, a),
            kind="requested",
            state="skipped",
            request_id=req_far["id"],
        )
        await _sql(
            owner_engine,
            a,
            "UPDATE tenant_modules SET enabled = true WHERE module_key = 'attendance'",
        )

        # Decided side, requeued by each decision change: guardian
        # link, portal, module, suspended, parent role, stale token.
        req2 = await _ask(client, w, "mum_a", "child_a", 8)
        version = 1
        await _decide(client, w, req2["id"], version)
        version += 1

        async def decided_state() -> str:
            [row] = [
                r
                for r in _mine(w, await _queue(owner_engine, a), "mum_a", "decided")
                if str(r.leave_request_id) == req2["id"]
            ]
            return str(row.state)

        async def flip() -> None:
            nonlocal version
            decision = "rejected" if version % 2 == 0 else "approved"
            await _decide(client, w, req2["id"], version, decision)
            version += 1
            assert await decided_state() == "pending"

        await _sql(
            owner_engine,
            a,
            "DELETE FROM student_guardians WHERE guardian_id = :g",
            g=w.guardians["mum_a"],
        )
        out = await deliver_all(app_engine, fake.transport())
        assert await decided_state() == "skipped"
        await _sql(
            owner_engine,
            a,
            "INSERT INTO student_guardians (student_id, guardian_id) VALUES (:s, :g)",
            s=w.children["child_a"],
            g=w.guardians["mum_a"],
        )
        await flip()
        await _set_flag_stage(owner_engine, "parent_portal", "off")
        await deliver_all(app_engine, fake.transport())
        assert await decided_state() == "skipped"
        await _set_flag_stage(owner_engine, "parent_portal", "pilot")
        await flip()
        await _sql(owner_engine, a, "UPDATE tenants SET status = 'suspended' WHERE id = :t", t=a.id)
        await deliver_all(app_engine, fake.transport())
        assert await decided_state() == "skipped"
        await _sql(owner_engine, a, "UPDATE tenants SET status = 'active' WHERE id = :t", t=a.id)
        await flip()
        await _sql(
            owner_engine,
            a,
            "DELETE FROM user_roles WHERE user_id = :u AND role_id IN"
            " (SELECT id FROM roles WHERE key = 'parent')",
            u=w.ids["mum_a"],
        )
        await deliver_all(app_engine, fake.transport())
        assert await decided_state() == "skipped"
        await _sql(
            owner_engine,
            a,
            "INSERT INTO user_roles (user_id, role_id)"
            " SELECT :u, id FROM roles WHERE key = 'parent'",
            u=w.ids["mum_a"],
        )
        await flip()
        await _sql(
            owner_engine, a, "UPDATE users SET token_version = 1 WHERE id = :u", u=w.ids["mum_a"]
        )
        await deliver_all(app_engine, fake.transport())
        assert await decided_state() == "no_phone"
        assert phones["mum_a"].received(fake) == []


async def test_flag_or_portal_off_queues_nothing(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    vapid_key: Any,  # noqa: F811 (fixture)
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    url = f"/api/v1/parent/children/{w.children['child_a']}/leave-requests"
    body = {"from_date": "2026-12-31", "to_date": "2026-12-31", "reason": REASON}
    # Leave flag off (migration default): submit refused, no queue,
    # neither subscribe surface opens on the leave pair.
    r = await client.post(url, headers=w.headers["mum_a"], json=body)
    assert r.status_code == 403, r.text
    assert await _queue(owner_engine, a) == []
    r = await client.get(PA, headers=w.headers["mum_a"])
    assert r.status_code == 200 and r.json()["enabled"] is False, r.text
    r = await client.get(SA, headers=w.headers["admin"])
    assert r.status_code == 200 and r.json()["enabled"] is False, r.text

    # Leave on, portal off: parents cannot ask or subscribe, and
    # nothing queues.
    async with _flags_on(owner_engine, a, "leave_requests"):
        r = await client.post(url, headers=w.headers["mum_a"], json=body)
        assert r.status_code == 403, r.text
        assert await _queue(owner_engine, a) == []
        r = await client.get(PA, headers=w.headers["mum_a"])
        assert r.status_code == 200 and r.json()["enabled"] is False, r.text
        r = await client.put(f"{PA}/phone", headers=w.headers["mum_a"], json=Phone.new().body())
        assert r.status_code == 403
