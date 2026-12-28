"""Phase 2 teacher-parent chat: eligibility, threads, quiet hours,
block/report/moderation, push queue.

A parent chats only about a linked child, only with the child's current
class teacher, subject teachers of the child's section, and the office.
History stays readable when eligibility ends; sending stops (404).
"""

import hashlib
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncEngine

from app.modules.chat import common
from app.modules.chat.notifications import deliver_all
from tests.conftest import TEST_USER_ID, School, set_context
from tests.test_attendance_alerts import FakePush, Phone, fake, vapid_key  # noqa: F401
from tests.test_attendance_api import _flags_on, _h, _one, _user

pytestmark = pytest.mark.anyio

N = "/api/v1/chat"
FLAGS = ("teacher_parent_chat", "parent_portal")


@dataclass
class World:
    school: School
    child_a: str
    child_b: str
    sec_a: str
    sara_staff: str  # Math teacher of section A
    nadia_staff: str  # class teacher of section A
    bilal_staff: str  # teacher of nothing
    sara: dict[str, str]
    sara_id: UUID
    nadia: dict[str, str]
    bilal: dict[str, str]
    parent_a: dict[str, str]
    parent_a_id: UUID
    parent_b: dict[str, str]
    accountant: dict[str, str]
    principal_far: dict[str, str]  # all permissions, branch 1 only


async def _world(owner: AsyncEngine, school: School, *, module: bool = True) -> World:
    b0, b1 = school.branch_ids
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        if module:
            await conn.execute(
                text(
                    "INSERT INTO tenant_modules (tenant_id, module_key, enabled)"
                    " VALUES (:t, 'chat', true) ON CONFLICT DO NOTHING"
                ),
                {"t": school.id},
            )
        cls = await _one(
            conn, "INSERT INTO classes (branch_id, name) VALUES (:b, 'Grade 5') RETURNING id", b=b0
        )
        math = await _one(conn, "INSERT INTO subjects (name) VALUES ('Math') RETURNING id")
        await conn.execute(
            text("INSERT INTO class_subjects (class_id, subject_id) VALUES (:c, :s)"),
            {"c": cls, "s": math},
        )

        async def staff_user(role: str, branch: UUID, name: str) -> tuple[UUID, UUID]:
            uid = await _user(conn, role)
            staff = await _one(
                conn,
                "INSERT INTO staff (user_id, branch_id, employee_no, name)"
                " VALUES (:u, :b, :no, :n) RETURNING id",
                u=uid,
                b=branch,
                no=f"E-{name}",
                n=name,
            )
            return uid, staff

        nadia_id, nadia_staff = await staff_user("teacher", b0, "Nadia")
        sara_id, sara_staff = await staff_user("teacher", b0, "Sara")
        bilal_id, bilal_staff = await staff_user("teacher", b0, "Bilal")
        sec_a = await _one(
            conn,
            "INSERT INTO sections (class_id, name, class_teacher_id) VALUES (:c, 'A', :t)"
            " RETURNING id",
            c=cls,
            t=nadia_staff,
        )
        sec_b = await _one(
            conn, "INSERT INTO sections (class_id, name) VALUES (:c, 'B') RETURNING id", c=cls
        )
        await conn.execute(
            text(
                "INSERT INTO teaching_assignments (staff_id, section_id, subject_id)"
                " VALUES (:st, :sec, :sub)"
            ),
            {"st": sara_staff, "sec": sec_a, "sub": math},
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

        async def parent(child_id: str) -> tuple[UUID, dict[str, str]]:
            uid = await _user(conn, "parent")
            guardian = await _one(
                conn,
                "INSERT INTO guardians (family_id, user_id, first_name, relation)"
                " SELECT family_id, :u, 'Aslam', 'father' FROM students WHERE id = :s"
                " RETURNING id",
                u=uid,
                s=child_id,
            )
            await conn.execute(
                text("INSERT INTO student_guardians (student_id, guardian_id) VALUES (:s, :g)"),
                {"s": child_id, "g": guardian},
            )
            return uid, _h(school, uid)

        parent_a_id, parent_a = await parent(child_a)
        _, parent_b = await parent(child_b)
        accountant_id = await _user(conn, "accountant")
        principal_far_id = await _user(conn, "principal", b1)
        return World(
            school=school,
            child_a=child_a,
            child_b=child_b,
            sec_a=str(sec_a),
            sara_staff=str(sara_staff),
            nadia_staff=str(nadia_staff),
            bilal_staff=str(bilal_staff),
            sara=_h(school, sara_id),
            sara_id=sara_id,
            nadia=_h(school, nadia_id),
            bilal=_h(school, bilal_id),
            parent_a=parent_a,
            parent_a_id=parent_a_id,
            parent_b=parent_b,
            accountant=_h(school, accountant_id),
            principal_far=_h(school, principal_far_id),
        )


def _parent_path(w: World, suffix: str = "") -> str:
    return f"/api/v1/parent/children/{w.child_a}/chat{suffix}"


async def _start(
    client: httpx.AsyncClient, w: World, staff_id: str | None = None
) -> httpx.Response:
    body: dict[str, Any] = (
        {"counterparty_type": "teacher", "staff_id": staff_id}
        if staff_id
        else {"counterparty_type": "office"}
    )
    return await client.post(f"{_parent_path(w)}/conversations", headers=w.parent_a, json=body)


async def _send_parent(
    client: httpx.AsyncClient, w: World, conversation_id: str, body: str
) -> httpx.Response:
    return await client.post(
        f"{_parent_path(w)}/conversations/{conversation_id}/messages",
        headers=w.parent_a,
        json={"body": body},
    )


async def _clear_flag_tenants(owner: AsyncEngine, school: School) -> None:
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        await conn.execute(text("DELETE FROM feature_flag_tenants"))


async def test_module_and_flag_gating(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a, module=False)
    admin = a.headers()
    async with _flags_on(owner_engine, a, *FLAGS):
        assert (await client.get(f"{N}/conversations", headers=admin)).status_code == 403
        resp = await client.get(f"{_parent_path(w)}/contacts", headers=w.parent_a)
        assert resp.status_code == 403
    await _clear_flag_tenants(owner_engine, a)
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await conn.execute(
            text(
                "INSERT INTO tenant_modules (tenant_id, module_key, enabled)"
                " VALUES (:t, 'chat', true)"
            ),
            {"t": a.id},
        )
    # Module on, flags off (seeded off): still refused.
    assert (await client.get(f"{N}/conversations", headers=admin)).status_code == 403
    async with _flags_on(owner_engine, a, "teacher_parent_chat"):
        assert (await client.get(f"{N}/conversations", headers=admin)).status_code == 200
        # Parent route additionally needs parent_portal.
        resp = await client.get(f"{_parent_path(w)}/contacts", headers=w.parent_a)
        assert resp.status_code == 403
        # The accountant holds no chat permission at all.
        assert (await client.get(f"{N}/conversations", headers=w.accountant)).status_code == 403
        assert (await client.get(f"{N}/settings", headers=w.accountant)).status_code == 403
    await _clear_flag_tenants(owner_engine, a)
    async with _flags_on(owner_engine, a, *FLAGS):
        resp = await client.get(f"{_parent_path(w)}/contacts", headers=w.parent_a)
        assert resp.status_code == 200


async def test_contacts_send_unread_read_and_office(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    admin = a.headers()
    async with _flags_on(owner_engine, a, *FLAGS):
        contacts = (await client.get(f"{_parent_path(w)}/contacts", headers=w.parent_a)).json()
        assert contacts["class_name"] == "Grade 5" and contacts["section_name"] == "A"
        by_name = {c["name"]: c for c in contacts["contacts"]}
        assert set(by_name) == {"Nadia", "Sara", "School office"}  # Bilal teaches nothing here
        assert by_name["Nadia"]["role_label"] == "Class teacher"
        assert by_name["Sara"]["role_label"] == "Math teacher"
        assert contacts["settings"]["timezone"] == "Asia/Karachi"

        # Ineligible counterparty and someone else's child: 404.
        assert (await _start(client, w, w.bilal_staff)).status_code == 404
        other = await client.get(
            f"/api/v1/parent/children/{w.child_b}/chat/contacts", headers=w.parent_a
        )
        assert other.status_code == 404

        started = await _start(client, w, w.sara_staff)
        assert started.status_code == 201, started.text
        conv = started.json()["id"]
        again = await _start(client, w, w.sara_staff)
        assert again.status_code == 200 and again.json()["id"] == conv  # one thread

        sent = await _send_parent(client, w, conv, "Assalamualaikum, Ali missed homework")
        assert sent.status_code == 201, sent.text
        assert sent.json()["message"]["seq"] == 1
        assert (await _send_parent(client, w, conv, "   ")).status_code == 422
        assert (await _send_parent(client, w, conv, "x" * 2001)).status_code == 422

        # Teacher inbox: only her thread, unread 1; Bilal sees nothing.
        inbox = (await client.get(f"{N}/conversations", headers=w.sara)).json()
        assert [c["id"] for c in inbox] == [conv] and inbox[0]["unread_count"] == 1
        assert inbox[0]["last_message_body"].startswith("Assalamualaikum")
        assert (await client.get(f"{N}/conversations", headers=w.bilal)).json() == []
        assert (await client.get(f"{N}/conversations/{conv}", headers=w.bilal)).status_code == 404
        # The other child's parent cannot reach the thread.
        assert (
            await client.get(
                f"/api/v1/parent/children/{w.child_b}/chat/conversations/{conv}",
                headers=w.parent_b,
            )
        ).status_code == 404

        messages = (await client.get(f"{N}/conversations/{conv}/messages", headers=w.sara)).json()
        assert [m["sender_kind"] for m in messages] == ["parent"]
        read = await client.post(f"{N}/conversations/{conv}/read", headers=w.sara, json={})
        assert read.json()["unread_count"] == 0
        parent_view = (
            await client.get(f"{_parent_path(w)}/conversations/{conv}/messages", headers=w.parent_a)
        ).json()
        assert parent_view[0]["read_by_other"] is True  # read receipt

        reply = await client.post(
            f"{N}/conversations/{conv}/messages",
            headers=w.sara,
            json={"body": "Waalaikum assalam, please submit tomorrow"},
        )
        assert reply.status_code == 201, reply.text
        threads = (await client.get(f"{_parent_path(w)}/conversations", headers=w.parent_a)).json()
        assert threads[0]["unread_count"] == 1 and threads[0]["can_send"] is True

        # Office thread: admin works it, the teacher cannot see it.
        office = (await _start(client, w)).json()["id"]
        await _send_parent(client, w, office, "Fee challan question")
        admin_inbox = (await client.get(f"{N}/conversations", headers=admin)).json()
        assert office in [c["id"] for c in admin_inbox]
        assert (await client.get(f"{N}/conversations/{office}", headers=w.sara)).status_code == 404
        office_reply = await client.post(
            f"{N}/conversations/{office}/messages",
            headers=admin,
            json={"body": "Please visit the office"},
        )
        assert office_reply.status_code == 201
        assert office_reply.json()["message"]["sender_kind"] == "office"
        # A moderator/admin cannot inject into the teacher thread.
        inject = await client.post(
            f"{N}/conversations/{conv}/messages", headers=admin, json={"body": "office here"}
        )
        assert inject.status_code == 404

        # Push queue rows: generic kinds, right recipients.
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            rows = (
                await conn.execute(
                    text(
                        "SELECT recipient_user_id, recipient_kind, state"
                        " FROM chat_notifications ORDER BY created_at, id"
                    )
                )
            ).all()
        kinds = {(str(r.recipient_user_id), r.recipient_kind) for r in rows}
        assert (str(w.sara_id), "teacher") in kinds
        assert (str(w.parent_a_id), "parent") in kinds
        assert all(r.state == "pending" for r in rows)

        # Assignment removed: history readable, sending stops for both.
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            await conn.execute(text("DELETE FROM teaching_assignments"))
        thread = (
            await client.get(f"{_parent_path(w)}/conversations/{conv}", headers=w.parent_a)
        ).json()
        assert thread["can_send"] is False
        assert (await _send_parent(client, w, conv, "still there?")).status_code == 404
        teacher_send = await client.post(
            f"{N}/conversations/{conv}/messages", headers=w.sara, json={"body": "yes"}
        )
        assert teacher_send.status_code == 404
        history = (
            await client.get(f"{_parent_path(w)}/conversations/{conv}/messages", headers=w.parent_a)
        ).json()
        assert len(history) == 2


async def test_quiet_hours_and_settings(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    admin = a.headers()
    async with _flags_on(owner_engine, a, *FLAGS):
        conv = (await _start(client, w, w.sara_staff)).json()["id"]
        # Office open only tomorrow: quiet right now, whatever the clock says.
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            local_now = (
                await conn.execute(
                    text("SELECT (now() AT TIME ZONE timezone) FROM tenants WHERE id = :t"),
                    {"t": a.id},
                )
            ).scalar_one()
        tomorrow = (local_now + timedelta(days=1)).isoweekday()
        put = await client.put(
            f"{N}/settings",
            headers=admin,
            json={
                "quiet_enabled": True,
                "office_days": [tomorrow],
                "office_start": "08:00:00",
                "office_end": "16:00:00",
            },
        )
        assert put.status_code == 200, put.text
        assert put.json()["quiet_now"] is True and put.json()["next_open_at"] is not None
        # Branch-scoped principal cannot change school-wide hours.
        assert (
            await client.put(
                f"{N}/settings",
                headers=w.principal_far,
                json={
                    "quiet_enabled": False,
                    "office_days": [1],
                    "office_start": "08:00:00",
                    "office_end": "16:00:00",
                },
            )
        ).status_code == 403
        assert (
            await client.put(
                f"{N}/settings",
                headers=admin,
                json={
                    "quiet_enabled": True,
                    "office_days": [1, 1],
                    "office_start": "16:00:00",
                    "office_end": "08:00:00",
                },
            )
        ).status_code == 422

        sent = await _send_parent(client, w, conv, "late night question")
        assert sent.status_code == 201  # accepted, not blocked
        assert sent.json()["quiet"] is True
        assert sent.json()["next_open_at"] is not None
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            due = (
                await conn.execute(text("SELECT max(due_at) FROM chat_notifications"))
            ).scalar_one()
        assert due > datetime.now(UTC)  # push delayed to the next opening

        off = await client.put(
            f"{N}/settings",
            headers=admin,
            json={
                "quiet_enabled": False,
                "office_days": [1, 2, 3, 4, 5, 6],
                "office_start": "08:00:00",
                "office_end": "16:00:00",
            },
        )
        assert off.json()["quiet_now"] is False
        sent2 = await _send_parent(client, w, conv, "morning question")
        assert sent2.json()["quiet"] is False and sent2.json()["next_open_at"] is None


async def test_block_report_and_moderation(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    admin = a.headers()
    async with _flags_on(owner_engine, a, *FLAGS):
        conv = (await _start(client, w, w.sara_staff)).json()["id"]
        msg = (await _send_parent(client, w, conv, "please check this")).json()["message"]

        report = await client.post(
            f"{_parent_path(w)}/conversations/{conv}/report",
            headers=w.parent_a,
            json={"message_id": msg["id"], "reason": "checking the report flow"},
        )
        assert report.status_code == 201, report.text
        bad = await client.post(
            f"{_parent_path(w)}/conversations/{conv}/report",
            headers=w.parent_a,
            json={"message_id": str(a.id), "reason": "not a message here"},
        )
        assert bad.status_code == 404

        # Moderation: admin sees the teacher thread; branch-1 principal does not.
        mod = (await client.get(f"{N}/moderation/conversations", headers=admin)).json()
        assert conv in [c["id"] for c in mod]
        assert (
            await client.get(f"{N}/moderation/conversations", headers=w.principal_far)
        ).json() == []
        assert (
            await client.get(
                f"{N}/moderation/conversations/{conv}/messages", headers=w.principal_far
            )
        ).status_code == 404
        assert (
            await client.post(
                f"{N}/conversations/{conv}/block",
                headers=w.principal_far,
                json={"reason": "wrong branch"},
            )
        ).status_code == 404
        # Teachers and accountants cannot moderate.
        assert (
            await client.get(f"{N}/moderation/conversations", headers=w.sara)
        ).status_code == 403
        assert (
            await client.get(f"{N}/moderation/reports", headers=w.accountant)
        ).status_code == 403

        blocked = await client.post(
            f"{N}/conversations/{conv}/block",
            headers=admin,
            json={"reason": "cooling off period"},
        )
        assert blocked.status_code == 200 and blocked.json()["is_blocked"] is True
        assert (await _send_parent(client, w, conv, "hello?")).status_code == 409
        teacher_send = await client.post(
            f"{N}/conversations/{conv}/messages", headers=w.sara, json={"body": "hello"}
        )
        assert teacher_send.status_code == 409
        history = (
            await client.get(f"{_parent_path(w)}/conversations/{conv}/messages", headers=w.parent_a)
        ).json()
        assert len(history) == 1  # history stays readable

        unblocked = await client.post(f"{N}/conversations/{conv}/unblock", headers=admin)
        assert unblocked.json()["is_blocked"] is False
        assert (await _send_parent(client, w, conv, "thank you")).status_code == 201

        reports = (await client.get(f"{N}/moderation/reports", headers=admin)).json()
        assert len(reports) == 1 and reports[0]["status"] == "open"
        resolved = await client.post(
            f"{N}/moderation/reports/{reports[0]['id']}/resolve",
            headers=admin,
            json={"note": "spoken to both sides"},
        )
        assert resolved.status_code == 200 and resolved.json()["status"] == "resolved"
        again = await client.post(
            f"{N}/moderation/reports/{reports[0]['id']}/resolve", headers=admin, json={}
        )
        assert again.status_code == 200  # idempotent
        assert (await client.get(f"{N}/moderation/reports", headers=admin)).json() == []


async def test_cross_tenant_invisible(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, b = two_schools
    w = await _world(owner_engine, a)
    await _world(owner_engine, b)  # module on for B too: invisibility, not gating
    async with _flags_on(owner_engine, a, *FLAGS):
        async with owner_engine.begin() as conn:
            await set_context(conn, b.id, TEST_USER_ID)
            for key in FLAGS:
                await conn.execute(
                    text(
                        "INSERT INTO feature_flag_tenants (tenant_id, flag_key)"
                        " VALUES (:t, :k) ON CONFLICT DO NOTHING"
                    ),
                    {"t": b.id, "k": key},
                )
        conv = (await _start(client, w, w.sara_staff)).json()["id"]
        await _send_parent(client, w, conv, "private to school A")
        assert (
            await client.get(f"{N}/conversations/{conv}", headers=b.headers())
        ).status_code == 404
        assert (await client.get(f"{N}/moderation/conversations", headers=b.headers())).json() == []
        assert (
            await client.get(f"{_parent_path(w)}/contacts", headers=b.headers())
        ).status_code in (403, 404)


async def test_audit_redaction_immutability_and_grants(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    app_engine: AsyncEngine,
    two_schools: tuple[School, School],
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    admin = a.headers()
    marker_body = "SECRET-BODY-9f27"
    marker_reason = "SECRET-REASON-9f27"
    marker_block = "SECRET-BLOCK-9f27"
    async with _flags_on(owner_engine, a, *FLAGS):
        conv = (await _start(client, w, w.sara_staff)).json()["id"]
        await _send_parent(client, w, conv, marker_body)
        await client.post(
            f"{_parent_path(w)}/conversations/{conv}/report",
            headers=w.parent_a,
            json={"reason": marker_reason},
        )
        await client.post(
            f"{N}/conversations/{conv}/block", headers=admin, json={"reason": marker_block}
        )
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        audit = (
            await conn.execute(
                text(
                    "SELECT coalesce(string_agg(row_to_json(audit_log)::text, ' '), '')"
                    " FROM audit_log"
                )
            )
        ).scalar_one()
    for secret in (marker_body, marker_reason, marker_block):
        assert secret not in audit
    # The app role cannot edit or delete messages, nor delete any chat row.
    async with app_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        grants = (
            await conn.execute(
                text(
                    "SELECT table_name, privilege_type FROM information_schema.role_table_grants"
                    " WHERE grantee = 'fss_app' AND table_name LIKE 'chat_%'"
                )
            )
        ).all()
    assert not [g for g in grants if g.privilege_type == "DELETE"]
    with pytest.raises(DBAPIError):
        async with app_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            await conn.execute(text("UPDATE chat_messages SET body = 'edited'"))
    # Even the owner cannot edit a message (guard trigger); deleting is
    # owner-only cleanup, which the teardown relies on.
    with pytest.raises(DBAPIError):
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            await conn.execute(text("UPDATE chat_messages SET body = 'edited'"))


async def test_send_rate_limit(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, *FLAGS):
        conv = (await _start(client, w, w.sara_staff)).json()["id"]
        common.SEND_LIMITER.clear()
        old_limit = common.SEND_LIMITER.limit
        common.SEND_LIMITER.limit = 3
        try:
            for i in range(3):
                assert (await _send_parent(client, w, conv, f"msg {i}")).status_code == 201
            limited = await _send_parent(client, w, conv, "one too many")
            assert limited.status_code == 429
            assert limited.headers.get("retry-after")
        finally:
            common.SEND_LIMITER.limit = old_limit
            common.SEND_LIMITER.clear()


async def test_push_worker_generic_payload_and_read_skip(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    app_engine: AsyncEngine,
    two_schools: tuple[School, School],
    fake: FakePush,  # noqa: F811 (fixture)
    vapid_key: Any,  # noqa: F811 (fixture)
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    admin = a.headers()
    phone = Phone.new()
    async with _flags_on(owner_engine, a, *FLAGS):
        await client.put(
            f"{N}/settings",
            headers=admin,
            json={
                "quiet_enabled": False,
                "office_days": [1, 2, 3, 4, 5, 6, 7],
                "office_start": "08:00:00",
                "office_end": "16:00:00",
            },
        )
        conv = (await _start(client, w, w.sara_staff)).json()["id"]
        body = phone.body()
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            await conn.execute(
                text(
                    "INSERT INTO push_subscriptions"
                    " (user_id, token_version, endpoint, endpoint_hash, p256dh, auth)"
                    " VALUES (:u, 0, :e, :h, :p, :auth)"
                ),
                {
                    "u": w.sara_id,
                    "e": body["endpoint"],
                    "h": hashlib.sha256(body["endpoint"].encode()).hexdigest(),
                    "p": body["p256dh"],
                    "auth": body["auth"],
                },
            )
        await _send_parent(client, w, conv, "SECRET message text for push test")
        out = await deliver_all(app_engine, fake.transport())
        assert out["errors"] == 0 and out["sent"] >= 1
        received = phone.received(fake)
        assert len(received) == 1
        assert received[0]["body"] == "You have a new message."
        assert "SECRET" not in str(received[0]) and "Ali" not in str(received[0])
        assert received[0]["url"] == "/teacher/chat"

        # Already read in-app before the worker runs: no push.
        await _send_parent(client, w, conv, "second message")
        await client.post(f"{N}/conversations/{conv}/read", headers=w.sara, json={})
        out = await deliver_all(app_engine, fake.transport())
        assert out["errors"] == 0
        assert len(phone.received(fake)) == 1
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            states = (
                await conn.execute(
                    text("SELECT state FROM chat_notifications ORDER BY created_at, id")
                )
            ).scalars()
        assert list(states) == ["sent", "skipped"]


# ---- Security SEND BACK S1-S7 regression tests (2026-12-28) ----


async def _custom_user(
    owner: AsyncEngine,
    school: School,
    key: str,
    permissions: list[str],
    branch: UUID | None = None,
) -> tuple[UUID, dict[str, str]]:
    """A login with a custom role holding exactly `permissions`."""
    uid = uuid4()
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        await conn.execute(
            text(
                "INSERT INTO users (id, username, password_hash)"
                " VALUES (:id, :u, '$argon2id$unused')"
            ),
            {"id": uid, "u": f"{key}-{uid.hex[:8]}"},
        )
        role = await _one(conn, "INSERT INTO roles (key, name) VALUES (:k, :k) RETURNING id", k=key)
        for perm in permissions:
            await conn.execute(
                text("INSERT INTO role_permissions (role_id, permission_key) VALUES (:r, :p)"),
                {"r": role, "p": perm},
            )
        await conn.execute(
            text("INSERT INTO user_roles (user_id, role_id, branch_id) VALUES (:u, :r, :b)"),
            {"u": uid, "r": role, "b": branch},
        )
    return uid, _h(school, uid)


async def _quiet_off(client: httpx.AsyncClient, admin: dict[str, str]) -> None:
    resp = await client.put(
        f"{N}/settings",
        headers=admin,
        json={
            "quiet_enabled": False,
            "office_days": [1, 2, 3, 4, 5, 6, 7],
            "office_start": "08:00:00",
            "office_end": "16:00:00",
        },
    )
    assert resp.status_code == 200, resp.text


async def test_branch_transfer_new_thread_old_history(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    """S1: after a branch transfer the live office/teacher threads are the
    new branch's; old-branch threads are read-only history and the old
    branch's office/moderator cannot see or moderate the new ones."""
    a, _ = two_schools
    w = await _world(owner_engine, a)
    b0, b1 = a.branch_ids
    _, old_office = await _custom_user(owner_engine, a, "old_office", ["chat.manage"], b0)
    new_office_id, new_office = await _custom_user(
        owner_engine, a, "new_office", ["chat.manage"], b1
    )
    old_office_id = None
    _, old_mod = await _custom_user(owner_engine, a, "old_mod", ["chat.moderate"], b0)
    _, new_mod = await _custom_user(owner_engine, a, "new_mod", ["chat.moderate"], b1)
    async with _flags_on(owner_engine, a, *FLAGS):
        await _quiet_off(client, a.headers())
        old_office_conv = (await _start(client, w)).json()["id"]
        assert (
            await _send_parent(client, w, old_office_conv, "old branch office")
        ).status_code == 201
        old_teacher_conv = (await _start(client, w, w.sara_staff)).json()["id"]
        assert (
            await _send_parent(client, w, old_teacher_conv, "old branch teacher")
        ).status_code == 201
        old_report = await client.post(
            f"{_parent_path(w)}/conversations/{old_office_conv}/report",
            headers=w.parent_a,
            json={"reason": "old branch report"},
        )
        assert old_report.status_code == 201

        # Transfer the child to branch 1: new class/section there, Sara
        # still teaches the new section, Nadia is still class teacher.
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            cls = await _one(
                conn,
                "INSERT INTO classes (branch_id, name) VALUES (:b, 'Grade 5') RETURNING id",
                b=b1,
            )
            sec = await _one(
                conn,
                "INSERT INTO sections (class_id, name, class_teacher_id)"
                " VALUES (:c, 'A', :t) RETURNING id",
                c=cls,
                t=UUID(w.nadia_staff),
            )
            math = await _one(conn, "SELECT id FROM subjects WHERE name = 'Math'")
            await conn.execute(
                text(
                    "INSERT INTO teaching_assignments (staff_id, section_id, subject_id)"
                    " VALUES (:st, :sec, :sub)"
                ),
                {"st": UUID(w.sara_staff), "sec": sec, "sub": math},
            )
            await conn.execute(
                text("UPDATE students SET branch_id = :b WHERE id = :s"),
                {"b": b1, "s": UUID(w.child_a)},
            )
            await conn.execute(
                text("UPDATE enrollments SET section_id = :sec WHERE student_id = :s"),
                {"sec": sec, "s": UUID(w.child_a)},
            )
            old_office_id = (
                await conn.execute(
                    text(
                        "SELECT ur.user_id FROM user_roles ur JOIN roles r ON r.id = ur.role_id"
                        " WHERE r.key = 'old_office'"
                    )
                )
            ).scalar_one()

        # Contacts point at no thread yet at the new branch.
        contacts = (await client.get(f"{_parent_path(w)}/contacts", headers=w.parent_a)).json()
        assert contacts["contacts"], contacts
        assert all(c["conversation_id"] is None for c in contacts["contacts"])

        # Old threads: history readable, sending stopped for everyone.
        old_view = (
            await client.get(
                f"{_parent_path(w)}/conversations/{old_office_conv}", headers=w.parent_a
            )
        ).json()
        assert old_view["can_send"] is False and old_view["branch_id"] == str(b0)
        assert (await _send_parent(client, w, old_office_conv, "still old?")).status_code == 404
        assert (await _send_parent(client, w, old_teacher_conv, "still old?")).status_code == 404
        sara_send = await client.post(
            f"{N}/conversations/{old_teacher_conv}/messages",
            headers=w.sara,
            json={"body": "old thread"},
        )
        assert sara_send.status_code == 404
        old_office_view = (
            await client.get(f"{N}/conversations/{old_office_conv}", headers=old_office)
        ).json()
        assert old_office_view["can_send"] is False  # history for old branch too
        assert (
            await client.post(
                f"{N}/conversations/{old_office_conv}/messages",
                headers=old_office,
                json={"body": "old office reply"},
            )
        ).status_code == 404
        # The new branch cannot see the old thread; the old cannot see new.
        assert (
            await client.get(f"{N}/conversations/{old_office_conv}", headers=new_office)
        ).status_code == 404

        # New office thread at the new branch.
        started = await _start(client, w)
        assert started.status_code == 201, started.text
        new_office_conv = started.json()["id"]
        assert new_office_conv != old_office_conv
        assert started.json()["branch_id"] == str(b1)
        assert (
            await _send_parent(client, w, new_office_conv, "new branch office")
        ).status_code == 201
        assert (
            await client.get(f"{N}/conversations/{new_office_conv}", headers=old_office)
        ).status_code == 404
        new_inbox = (await client.get(f"{N}/conversations", headers=new_office)).json()
        assert [c["id"] for c in new_inbox] == [new_office_conv]
        old_inbox = (await client.get(f"{N}/conversations", headers=old_office)).json()
        assert [c["id"] for c in old_inbox] == [old_office_conv]
        # Push for the new message goes to new-branch holders, not old.
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            recipients = set(
                (
                    await conn.execute(
                        text(
                            "SELECT recipient_user_id FROM chat_notifications"
                            " WHERE conversation_id = :c AND recipient_kind = 'office'"
                        ),
                        {"c": UUID(new_office_conv)},
                    )
                ).scalars()
            )
        assert new_office_id in recipients and old_office_id not in recipients

        # New teacher thread with the same teacher; old stays history.
        started_teacher = await _start(client, w, w.sara_staff)
        assert started_teacher.status_code == 201
        assert started_teacher.json()["id"] != old_teacher_conv
        assert (
            await _send_parent(client, w, started_teacher.json()["id"], "new branch teacher")
        ).status_code == 201

        # Moderation follows the branch too, reports included.
        new_report = await client.post(
            f"{_parent_path(w)}/conversations/{new_office_conv}/report",
            headers=w.parent_a,
            json={"reason": "new branch report"},
        )
        assert new_report.status_code == 201
        old_mod_list = (await client.get(f"{N}/moderation/conversations", headers=old_mod)).json()
        assert old_office_conv in [c["id"] for c in old_mod_list]
        assert new_office_conv not in [c["id"] for c in old_mod_list]
        new_mod_list = (await client.get(f"{N}/moderation/conversations", headers=new_mod)).json()
        assert new_office_conv in [c["id"] for c in new_mod_list]
        assert old_office_conv not in [c["id"] for c in new_mod_list]
        assert (
            await client.post(
                f"{N}/conversations/{new_office_conv}/block",
                headers=old_mod,
                json={"reason": "wrong branch"},
            )
        ).status_code == 404
        assert (
            await client.post(
                f"{N}/conversations/{old_office_conv}/block",
                headers=new_mod,
                json={"reason": "wrong branch"},
            )
        ).status_code == 404
        old_reports = (await client.get(f"{N}/moderation/reports", headers=old_mod)).json()
        assert [r["id"] for r in old_reports] == [old_report.json()["id"]]
        new_reports = (await client.get(f"{N}/moderation/reports", headers=new_mod)).json()
        assert [r["id"] for r in new_reports] == [new_report.json()["id"]]

        # Parent history keeps both office threads.
        threads = (await client.get(f"{_parent_path(w)}/conversations", headers=w.parent_a)).json()
        assert {old_office_conv, new_office_conv} <= {t["id"] for t in threads}


async def test_inactive_staff_loses_teacher_threads(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    """S2: deactivating the staff record hides own teacher threads at once."""
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, *FLAGS):
        conv = (await _start(client, w, w.sara_staff)).json()["id"]
        await _send_parent(client, w, conv, "hello teacher")
        assert (await client.get(f"{N}/conversations", headers=w.sara)).json()
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            await conn.execute(
                text("UPDATE staff SET status = 'inactive' WHERE id = :s"),
                {"s": UUID(w.sara_staff)},
            )
        assert (await client.get(f"{N}/conversations", headers=w.sara)).json() == []
        assert (await client.get(f"{N}/conversations/{conv}", headers=w.sara)).status_code == 404
        assert (
            await client.get(f"{N}/conversations/{conv}/messages", headers=w.sara)
        ).status_code == 404
        assert (
            await client.post(f"{N}/conversations/{conv}/read", headers=w.sara, json={})
        ).status_code == 404
        assert (
            await client.post(
                f"{N}/conversations/{conv}/report", headers=w.sara, json={"reason": "x"}
            )
        ).status_code == 404
        assert (
            await client.post(
                f"{N}/conversations/{conv}/messages", headers=w.sara, json={"body": "hi"}
            )
        ).status_code == 404
        # Parent side: history readable, can no longer send to her.
        thread = (
            await client.get(f"{_parent_path(w)}/conversations/{conv}", headers=w.parent_a)
        ).json()
        assert thread["can_send"] is False
        assert (await _send_parent(client, w, conv, "are you there?")).status_code == 404


async def test_moderator_cannot_fake_seen(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    """S3: moderation is not in the staff inbox scope; only a party's read
    marker makes the parent's message Seen."""
    a, _ = two_schools
    w = await _world(owner_engine, a)
    b0 = a.branch_ids[0]
    _, mod = await _custom_user(owner_engine, a, "chat_mod", ["chat.view", "chat.moderate"], b0)
    admin = a.headers()
    async with _flags_on(owner_engine, a, *FLAGS):
        conv = (await _start(client, w, w.sara_staff)).json()["id"]
        await _send_parent(client, w, conv, "please read this")
        # Staff inbox routes: the teacher thread is invisible to a
        # non-party moderator, however they reach for it.
        assert (await client.get(f"{N}/conversations", headers=mod)).json() == []
        assert (await client.get(f"{N}/conversations/{conv}", headers=mod)).status_code == 404
        assert (
            await client.get(f"{N}/conversations/{conv}/messages", headers=mod)
        ).status_code == 404
        assert (
            await client.post(f"{N}/conversations/{conv}/read", headers=mod, json={})
        ).status_code == 404
        assert (
            await client.post(f"{N}/conversations/{conv}/report", headers=mod, json={"reason": "x"})
        ).status_code == 404
        assert (
            await client.post(
                f"{N}/conversations/{conv}/messages", headers=mod, json={"body": "hi"}
            )
        ).status_code == 404
        # Moderation endpoints still read it, without marking anything.
        mod_list = (await client.get(f"{N}/moderation/conversations", headers=mod)).json()
        assert conv in [c["id"] for c in mod_list]
        assert (
            await client.get(f"{N}/moderation/conversations/{conv}/messages", headers=mod)
        ).status_code == 200
        parent_view = (
            await client.get(f"{_parent_path(w)}/conversations/{conv}/messages", headers=w.parent_a)
        ).json()
        assert parent_view[0]["read_by_other"] is False  # not Seen: teacher has not read
        # The teacher reading it is what makes it Seen.
        await client.post(f"{N}/conversations/{conv}/read", headers=w.sara, json={})
        parent_view = (
            await client.get(f"{_parent_path(w)}/conversations/{conv}/messages", headers=w.parent_a)
        ).json()
        assert parent_view[0]["read_by_other"] is True

        # Office thread: a moderator without chat.manage cannot mark read;
        # an office holder (admin) reading it does make it Seen.
        office = (await _start(client, w)).json()["id"]
        await _send_parent(client, w, office, "office question")
        assert (
            await client.post(f"{N}/conversations/{office}/read", headers=mod, json={})
        ).status_code == 404
        parent_view = (
            await client.get(
                f"{_parent_path(w)}/conversations/{office}/messages", headers=w.parent_a
            )
        ).json()
        assert parent_view[0]["read_by_other"] is False
        await client.post(f"{N}/conversations/{office}/read", headers=admin, json={})
        parent_view = (
            await client.get(
                f"{_parent_path(w)}/conversations/{office}/messages", headers=w.parent_a
            )
        ).json()
        assert parent_view[0]["read_by_other"] is True


async def _phone_for(owner: AsyncEngine, school: School, user_id: UUID, phone: Phone) -> None:
    body = phone.body()
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        await conn.execute(
            text(
                "INSERT INTO push_subscriptions"
                " (user_id, token_version, endpoint, endpoint_hash, p256dh, auth)"
                " VALUES (:u, 0, :e, :h, :p, :auth)"
            ),
            {
                "u": user_id,
                "e": body["endpoint"],
                "h": hashlib.sha256(body["endpoint"].encode()).hexdigest(),
                "p": body["p256dh"],
                "auth": body["auth"],
            },
        )


async def _notification_states(owner: AsyncEngine, school: School) -> list[tuple[str, str, str]]:
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        rows = (
            await conn.execute(
                text(
                    "SELECT recipient_user_id, recipient_kind, state"
                    " FROM chat_notifications ORDER BY created_at, id"
                )
            )
        ).all()
    return [(str(r.recipient_user_id), r.recipient_kind, r.state) for r in rows]


async def test_push_worker_rechecks_recipient_eligibility(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    app_engine: AsyncEngine,
    two_schools: tuple[School, School],
    fake: FakePush,  # noqa: F811 (fixture)
    vapid_key: Any,  # noqa: F811 (fixture)
) -> None:
    """S4: queued pushes are skipped when the recipient stops being
    eligible before the worker claims them (office, teacher, parent
    link, and parent_portal each covered)."""
    a, _ = two_schools
    w = await _world(owner_engine, a)
    admin = a.headers()
    b0 = a.branch_ids[0]
    manage_id, _manage = await _custom_user(owner_engine, a, "office_only", ["chat.manage"], b0)
    sara_phone, manage_phone, parent_phone = Phone.new(), Phone.new(), Phone.new()
    async with _flags_on(owner_engine, a, *FLAGS):
        await _quiet_off(client, admin)
        await _phone_for(owner_engine, a, w.sara_id, sara_phone)
        await _phone_for(owner_engine, a, manage_id, manage_phone)
        await _phone_for(owner_engine, a, w.parent_a_id, parent_phone)

        # Office holder loses chat.manage after the message queued.
        office = (await _start(client, w)).json()["id"]
        await _send_parent(client, w, office, "office push")
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            await conn.execute(text("DELETE FROM user_roles WHERE user_id = :u"), {"u": manage_id})
        out = await deliver_all(app_engine, fake.transport())
        assert out["errors"] == 0
        assert manage_phone.received(fake) == []
        states = await _notification_states(owner_engine, a)
        assert (str(manage_id), "office", "skipped") in states

        # Teacher loses the assignment after the message queued.
        conv = (await _start(client, w, w.sara_staff)).json()["id"]
        await _send_parent(client, w, conv, "teacher push")
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            await conn.execute(text("DELETE FROM teaching_assignments"))
        out = await deliver_all(app_engine, fake.transport())
        assert out["errors"] == 0
        assert sara_phone.received(fake) == []
        states = await _notification_states(owner_engine, a)
        assert (str(w.sara_id), "teacher", "skipped") in states

        # parent_portal switched off after the office reply queued
        # (second child's parent, so the first parent stays usable).
        office_b = (
            await client.post(
                f"/api/v1/parent/children/{w.child_b}/chat/conversations",
                headers=w.parent_b,
                json={"counterparty_type": "office"},
            )
        ).json()["id"]
        reply = await client.post(
            f"{N}/conversations/{office_b}/messages",
            headers=admin,
            json={"body": "office reply"},
        )
        assert reply.status_code == 201, reply.text
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            await conn.execute(
                text("DELETE FROM feature_flag_tenants WHERE flag_key = 'parent_portal'")
            )
        out = await deliver_all(app_engine, fake.transport())
        assert out["errors"] == 0
        states = await _notification_states(owner_engine, a)
        assert any(kind == "parent" and state == "skipped" for _, kind, state in states)
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            await conn.execute(
                text(
                    "INSERT INTO feature_flag_tenants (tenant_id, flag_key)"
                    " VALUES (:t, 'parent_portal')"
                ),
                {"t": a.id},
            )

        # Guardian link removed after the teacher reply queued.
        nadia_conv = (await _start(client, w, w.nadia_staff)).json()["id"]
        reply = await client.post(
            f"{N}/conversations/{nadia_conv}/messages",
            headers=w.nadia,
            json={"body": "class teacher reply"},
        )
        assert reply.status_code == 201, reply.text
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            await conn.execute(
                text(
                    "DELETE FROM student_guardians WHERE student_id = :s"
                    " AND guardian_id IN (SELECT id FROM guardians WHERE user_id = :u)"
                ),
                {"s": UUID(w.child_a), "u": w.parent_a_id},
            )
        out = await deliver_all(app_engine, fake.transport())
        assert out["errors"] == 0
        assert parent_phone.received(fake) == []
        states = await _notification_states(owner_engine, a)
        assert (str(w.parent_a_id), "parent", "skipped") in states


async def test_report_dedupe_limiter_and_push_coalescing(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    """S5: repeat reports dedupe to one open row, distinct reports are
    rate-limited, moderators see the open count, and a burst of messages
    leaves one pending push per recipient + conversation."""
    a, _ = two_schools
    w = await _world(owner_engine, a)
    admin = a.headers()
    async with _flags_on(owner_engine, a, *FLAGS):
        await _quiet_off(client, admin)
        conv = (await _start(client, w, w.sara_staff)).json()["id"]
        msgs = []
        for i in range(3):
            sent = await _send_parent(client, w, conv, f"burst {i}")
            assert sent.status_code == 201
            msgs.append(sent.json()["message"]["id"])
        # One pending push for Sara; the earlier two were superseded.
        states = await _notification_states(owner_engine, a)
        sara_states = [s for uid, kind, s in states if uid == str(w.sara_id)]
        assert sara_states == ["skipped", "skipped", "pending"]

        common.REPORT_LIMITER.clear()
        old_limit = common.REPORT_LIMITER.limit
        common.REPORT_LIMITER.limit = 2
        try:
            first = await client.post(
                f"{_parent_path(w)}/conversations/{conv}/report",
                headers=w.parent_a,
                json={"message_id": msgs[0], "reason": "first"},
            )
            assert first.status_code == 201
            repeat = await client.post(
                f"{_parent_path(w)}/conversations/{conv}/report",
                headers=w.parent_a,
                json={"message_id": msgs[0], "reason": "again and again"},
            )
            assert repeat.status_code == 201
            assert repeat.json()["id"] == first.json()["id"]  # deduped
            thread_report = await client.post(
                f"{_parent_path(w)}/conversations/{conv}/report",
                headers=w.parent_a,
                json={"reason": "whole thread"},
            )
            assert thread_report.status_code == 201
            repeat_thread = await client.post(
                f"{_parent_path(w)}/conversations/{conv}/report",
                headers=w.parent_a,
                json={"reason": "whole thread again"},
            )
            assert repeat_thread.json()["id"] == thread_report.json()["id"]
            # A third distinct report from the same login is rate-limited.
            limited = await client.post(
                f"{_parent_path(w)}/conversations/{conv}/report",
                headers=w.parent_a,
                json={"message_id": msgs[1], "reason": "one too many"},
            )
            assert limited.status_code == 429
            assert limited.headers.get("retry-after")
        finally:
            common.REPORT_LIMITER.limit = old_limit
            common.REPORT_LIMITER.clear()

        # Exactly two open reports; moderators see the count, parties do not.
        reports = (await client.get(f"{N}/moderation/reports", headers=admin)).json()
        assert len(reports) == 2
        mod_list = (await client.get(f"{N}/moderation/conversations", headers=admin)).json()
        assert [c["open_report_count"] for c in mod_list if c["id"] == conv] == [2]
        parent_view = (
            await client.get(f"{_parent_path(w)}/conversations/{conv}", headers=w.parent_a)
        ).json()
        assert parent_view["open_report_count"] == 0
        sara_inbox = (await client.get(f"{N}/conversations", headers=w.sara)).json()
        assert sara_inbox[0]["open_report_count"] == 0

        # After resolution the same message can be reported again (new row).
        resolved = await client.post(
            f"{N}/moderation/reports/{first.json()['id']}/resolve",
            headers=admin,
            json={"note": "checked"},
        )
        assert resolved.status_code == 200
        again = await client.post(
            f"{_parent_path(w)}/conversations/{conv}/report",
            headers=w.parent_a,
            json={"message_id": msgs[0], "reason": "it happened again"},
        )
        assert again.status_code == 201
        assert again.json()["id"] != first.json()["id"]


async def test_manage_only_and_moderate_only_roles(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    """S6: chat.manage alone works the office inbox + settings read;
    chat.moderate alone works moderation only; neither needs chat.view,
    and teacher threads stay behind chat.view + own staff record."""
    a, _ = two_schools
    w = await _world(owner_engine, a)
    b0 = a.branch_ids[0]
    _, manage = await _custom_user(owner_engine, a, "manage_only", ["chat.manage"], b0)
    _, manage_wide = await _custom_user(owner_engine, a, "manage_wide", ["chat.manage"])
    _, moderate = await _custom_user(owner_engine, a, "moderate_only", ["chat.moderate"], b0)
    async with _flags_on(owner_engine, a, *FLAGS):
        office = (await _start(client, w)).json()["id"]
        await _send_parent(client, w, office, "office hello")
        teacher_conv = (await _start(client, w, w.sara_staff)).json()["id"]
        await _send_parent(client, w, teacher_conv, "teacher hello")

        # Manage-only: office inbox end to end, settings readable.
        inbox = (await client.get(f"{N}/conversations", headers=manage)).json()
        assert [c["id"] for c in inbox] == [office]
        assert (await client.get(f"{N}/conversations/{office}", headers=manage)).status_code == 200
        assert (
            await client.get(f"{N}/conversations/{office}/messages", headers=manage)
        ).status_code == 200
        assert (
            await client.post(f"{N}/conversations/{office}/read", headers=manage, json={})
        ).status_code == 200
        reply = await client.post(
            f"{N}/conversations/{office}/messages",
            headers=manage,
            json={"body": "office reply"},
        )
        assert reply.status_code == 201, reply.text
        assert reply.json()["message"]["sender_kind"] == "office"
        assert (
            await client.post(
                f"{N}/conversations/{office}/report",
                headers=manage,
                json={"reason": "office report"},
            )
        ).status_code == 201
        assert (await client.get(f"{N}/settings", headers=manage)).status_code == 200
        # Branch-scoped manage cannot change school-wide hours; wide can.
        body = {
            "quiet_enabled": False,
            "office_days": [1, 2, 3, 4, 5, 6],
            "office_start": "08:00:00",
            "office_end": "16:00:00",
        }
        assert (await client.put(f"{N}/settings", headers=manage, json=body)).status_code == 403
        assert (
            await client.put(f"{N}/settings", headers=manage_wide, json=body)
        ).status_code == 200
        # Teacher threads and moderation stay closed to manage-only.
        assert (
            await client.get(f"{N}/conversations/{teacher_conv}", headers=manage)
        ).status_code == 404
        assert (
            await client.get(f"{N}/moderation/conversations", headers=manage)
        ).status_code == 403

        # Moderate-only: moderation end to end, no inbox/settings.
        assert (await client.get(f"{N}/conversations", headers=moderate)).status_code == 403
        assert (await client.get(f"{N}/settings", headers=moderate)).status_code == 403
        mod_list = (await client.get(f"{N}/moderation/conversations", headers=moderate)).json()
        assert {office, teacher_conv} <= {c["id"] for c in mod_list}
        assert (
            await client.get(
                f"{N}/moderation/conversations/{teacher_conv}/messages", headers=moderate
            )
        ).status_code == 200
        assert (await client.get(f"{N}/moderation/reports", headers=moderate)).status_code == 200
        assert (
            await client.post(
                f"{N}/conversations/{teacher_conv}/block",
                headers=moderate,
                json={"reason": "cooling off"},
            )
        ).status_code == 200
        assert (
            await client.post(f"{N}/conversations/{teacher_conv}/unblock", headers=moderate)
        ).status_code == 200
