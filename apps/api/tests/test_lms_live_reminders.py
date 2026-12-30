"""Phase 3 LMS live-class reminders: the push queue + worker.

Scheduling queues one reminder per recipient login (recipient
students' parents + host teacher) due 15 minutes before start;
edit/cancel/series changes reconcile the queue in the same
transaction; the worker rechecks eligibility at send and pushes a
generic message (no meeting link, no child name).
"""

import hashlib
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.modules.lms.reminders import MAX_SENDS, deliver_all, purge_old
from tests.conftest import TEST_USER_ID, School, set_context
from tests.test_attendance_alerts import FakePush, Phone, fake, vapid_key  # noqa: F401
from tests.test_attendance_api import _flags_on
from tests.test_lms_live import FLAGS, MEET, L, World, _body, _world

pytestmark = pytest.mark.anyio


async def _rows(owner: AsyncEngine, school: School, session_id: str) -> list[dict[str, Any]]:
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        rows = (
            await conn.execute(
                text(
                    "SELECT recipient_user_id, recipient_kind, kind, state, due_at,"
                    " sent_at, send_count"
                    " FROM live_class_reminders WHERE session_id = :s"
                    " ORDER BY recipient_kind, recipient_user_id"
                ),
                {"s": session_id},
            )
        ).all()
    return [r._asdict() for r in rows]


async def _parent_user(owner: AsyncEngine, school: School, student_id: str) -> UUID:
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        user_id = (
            await conn.execute(
                text(
                    "SELECT g.user_id FROM student_guardians sg"
                    " JOIN guardians g ON g.id = sg.guardian_id"
                    " WHERE sg.student_id = :s"
                ),
                {"s": student_id},
            )
        ).scalar_one()
        return UUID(str(user_id))


async def _teacher_user(owner: AsyncEngine, school: School, staff_id: str) -> UUID:
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        user_id = (
            await conn.execute(text("SELECT user_id FROM staff WHERE id = :s"), {"s": staff_id})
        ).scalar_one()
        return UUID(str(user_id))


async def _add_phone(owner: AsyncEngine, school: School, user_id: UUID, phone: Phone) -> None:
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


def _patch_body(made: dict[str, Any], **over: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "title": made["title"],
        "meeting_url": MEET,
        "starts_at": made["starts_at"],
        "ends_at": made["ends_at"],
    }
    body.update(over)
    return body


async def test_queue_whole_section_selected_and_idempotent(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    school, _ = two_schools
    w: World = await _world(owner_engine, school)
    parent = await _parent_user(owner_engine, school, w.child)
    parent2 = await _parent_user(owner_engine, school, w.child2)
    parent_b = await _parent_user(owner_engine, school, w.other_child)
    sara = await _teacher_user(owner_engine, school, w.sara_staff)
    async with _flags_on(owner_engine, school, *FLAGS):
        r = await client.post(L, headers=w.sara, json=_body(w, start_in=timedelta(hours=2)))
        assert r.status_code == 201, r.text
        made = r.json()
        starts = datetime.fromisoformat(made["starts_at"])
        assert made["reminders_queued"] == 3  # two section-A parents + host teacher
        assert datetime.fromisoformat(made["reminder_at"]) == starts - timedelta(minutes=15)
        rows = await _rows(owner_engine, school, made["id"])
        assert {(row["recipient_user_id"], row["recipient_kind"]) for row in rows} == {
            (parent, "parent"),
            (parent2, "parent"),
            (sara, "teacher"),
        }  # section B's parent and the stranger get nothing
        assert parent_b not in {row["recipient_user_id"] for row in rows}
        assert all(row["state"] == "pending" and row["kind"] == "before_15m" for row in rows)
        assert all(row["due_at"] == starts - timedelta(minutes=15) for row in rows)

        # A title-only edit changes nothing in the queue (idempotent).
        r = await client.patch(
            f"{L}/{made['id']}", headers=w.sara, json=_patch_body(made, title="Renamed")
        )
        assert r.status_code == 200, r.text
        assert await _rows(owner_engine, school, made["id"]) == rows

        # Selected students: only that child's parent + the teacher.
        r = await client.post(
            L,
            headers=w.sara,
            json=_body(
                w,
                start_in=timedelta(hours=5),
                audience="selected",
                student_ids=[w.child],
            ),
        )
        assert r.status_code == 201, r.text
        selected = r.json()
        assert selected["reminders_queued"] == 2
        rows = await _rows(owner_engine, school, selected["id"])
        assert {(row["recipient_user_id"], row["recipient_kind"]) for row in rows} == {
            (parent, "parent"),
            (sara, "teacher"),
        }


async def test_edit_move_recipients_and_cancel_reconcile(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    school, _ = two_schools
    w = await _world(owner_engine, school)
    parent = await _parent_user(owner_engine, school, w.child)
    parent2 = await _parent_user(owner_engine, school, w.child2)
    sara = await _teacher_user(owner_engine, school, w.sara_staff)
    async with _flags_on(owner_engine, school, *FLAGS):
        r = await client.post(
            L,
            headers=w.sara,
            json=_body(w, audience="selected", student_ids=[w.child]),
        )
        assert r.status_code == 201, r.text
        made = r.json()
        starts = datetime.fromisoformat(made["starts_at"])
        ends = datetime.fromisoformat(made["ends_at"])

        # Move +1h and switch the recipient to the other child: the
        # old parent's pending reminder is cancelled, the new parent
        # and the teacher move to the new due time. No stale rows.
        r = await client.patch(
            f"{L}/{made['id']}",
            headers=w.sara,
            json=_patch_body(
                made,
                starts_at=(starts + timedelta(hours=1)).isoformat(),
                ends_at=(ends + timedelta(hours=1)).isoformat(),
                audience="selected",
                student_ids=[w.child2],
            ),
        )
        assert r.status_code == 200, r.text
        by_user = {
            row["recipient_user_id"]: row for row in await _rows(owner_engine, school, made["id"])
        }
        new_due = starts + timedelta(hours=1) - timedelta(minutes=15)
        assert by_user[parent]["state"] == "cancelled"
        assert by_user[parent2]["state"] == "pending" and by_user[parent2]["due_at"] == new_due
        assert by_user[sara]["state"] == "pending" and by_user[sara]["due_at"] == new_due

        # Back to the whole section: the first parent is revived.
        r = await client.patch(
            f"{L}/{made['id']}",
            headers=w.sara,
            json=_patch_body(
                r.json(),
                audience="section",
                student_ids=[],
            ),
        )
        assert r.status_code == 200, r.text
        by_user = {
            row["recipient_user_id"]: row for row in await _rows(owner_engine, school, made["id"])
        }
        assert by_user[parent]["state"] == "pending" and by_user[parent]["due_at"] == new_due
        assert by_user[parent2]["state"] == "pending"

        # Cancel: every pending reminder is cancelled with the class.
        r = await client.post(f"{L}/{made['id']}/cancel", headers=w.sara)
        assert r.status_code == 200, r.text
        assert r.json()["reminder_at"] is None and r.json()["reminders_queued"] == 0
        rows = await _rows(owner_engine, school, made["id"])
        assert rows and all(row["state"] == "cancelled" for row in rows)


async def test_series_reminders_edit_and_cancel_future(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    school, _ = two_schools
    w = await _world(owner_engine, school)
    async with _flags_on(owner_engine, school, *FLAGS):
        r = await client.post(
            L + "/series",
            headers=w.sara,
            json=_body(w, audience="selected", student_ids=[w.child], occurrences=3),
        )
        assert r.status_code == 201, r.text
        occ = r.json()
        assert len(occ) == 3
        for made in occ:  # each occurrence queues its own reminders
            rows = await _rows(owner_engine, school, made["id"])
            assert len(rows) == 2 and all(row["state"] == "pending" for row in rows)
            starts = datetime.fromisoformat(made["starts_at"])
            assert all(row["due_at"] == starts - timedelta(minutes=15) for row in rows)

        # Edit this-and-future from occurrence 2, shifting +2h: only
        # occurrences 2 and 3 move.
        second = occ[1]
        starts = datetime.fromisoformat(second["starts_at"])
        ends = datetime.fromisoformat(second["ends_at"])
        r = await client.patch(
            f"{L}/{second['id']}/series",
            headers=w.sara,
            json=_patch_body(
                second,
                starts_at=(starts + timedelta(hours=2)).isoformat(),
                ends_at=(ends + timedelta(hours=2)).isoformat(),
            ),
        )
        assert r.status_code == 200, r.text
        first_rows = await _rows(owner_engine, school, occ[0]["id"])
        first_starts = datetime.fromisoformat(occ[0]["starts_at"])
        assert all(row["due_at"] == first_starts - timedelta(minutes=15) for row in first_rows)
        for made in occ[1:]:
            rows = await _rows(owner_engine, school, made["id"])
            moved = datetime.fromisoformat(made["starts_at"]) + timedelta(hours=2)
            assert all(row["due_at"] == moved - timedelta(minutes=15) for row in rows)

        # Cancel this-and-future from occurrence 2: occurrence 1
        # keeps its pending reminders, 2 and 3 are cancelled.
        r = await client.post(f"{L}/{second['id']}/cancel-series", headers=w.sara)
        assert r.status_code == 200, r.text
        assert all(
            row["state"] == "pending" for row in await _rows(owner_engine, school, occ[0]["id"])
        )
        for made in occ[1:]:
            assert all(
                row["state"] == "cancelled" for row in await _rows(owner_engine, school, made["id"])
            )


async def test_worker_sends_generic_and_rechecks(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    app_engine: AsyncEngine,
    two_schools: tuple[School, School],
    fake: FakePush,  # noqa: F811 (fixture)
    vapid_key: Any,  # noqa: F811 (fixture)
) -> None:
    school, _ = two_schools
    w = await _world(owner_engine, school)
    parent = await _parent_user(owner_engine, school, w.child)
    sara = await _teacher_user(owner_engine, school, w.sara_staff)
    parent_phone, teacher_phone = Phone.new(), Phone.new()
    await _add_phone(owner_engine, school, parent, parent_phone)
    await _add_phone(owner_engine, school, sara, teacher_phone)
    async with _flags_on(owner_engine, school, *FLAGS):
        # Starts in 10 minutes: the reminder is already due.
        r = await client.post(L, headers=w.sara, json=_body(w, start_in=timedelta(minutes=10)))
        assert r.status_code == 201, r.text
        made = r.json()
        out = await deliver_all(app_engine, fake.transport())
        assert out["errors"] == 0 and out["sent"] == 2, out
        received = parent_phone.received(fake)
        assert len(received) == 1
        assert received[0]["title"] == f"School {school.slug}"
        assert received[0]["body"] == "A live class starts soon. Open the app to join."
        assert received[0]["url"] == "/parent/live-classes"
        assert MEET not in str(received[0]) and "Ali" not in str(received[0])
        assert "Fractions" not in str(received[0])  # no class title either
        teacher_received = teacher_phone.received(fake)
        assert len(teacher_received) == 1
        assert teacher_received[0]["url"] == "/teacher/live-classes"
        states = {
            row["recipient_kind"]: row["state"]
            for row in await _rows(owner_engine, school, made["id"])
            if row["recipient_user_id"] in (parent, sara)
        }
        assert states == {"parent": "sent", "teacher": "sent"}
        # The other section-A parent has no phone: no_phone, not sent.
        others = [
            row
            for row in await _rows(owner_engine, school, made["id"])
            if row["recipient_user_id"] not in (parent, sara)
        ]
        assert [row["state"] for row in others] == ["no_phone"]
        # Running again sends nothing twice.
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 0 and len(parent_phone.received(fake)) == 1

        # Eligibility rechecked at send: unlink the guardian after
        # queueing and the reminder is skipped, never sent. (Cancel
        # the first class so the teacher's slot frees up.)
        assert (await client.post(f"{L}/{made['id']}/cancel", headers=w.sara)).status_code == 200
        r = await client.post(
            L,
            headers=w.sara,
            json=_body(
                w,
                start_in=timedelta(minutes=12),
                audience="selected",
                student_ids=[w.child],
            ),
        )
        assert r.status_code == 201, r.text
        unlinked = r.json()
        async with owner_engine.begin() as conn:
            await set_context(conn, school.id, TEST_USER_ID)
            await conn.execute(
                text("DELETE FROM student_guardians WHERE student_id = :s"), {"s": w.child}
            )
        out = await deliver_all(app_engine, fake.transport())
        assert out["errors"] == 0
        assert len(parent_phone.received(fake)) == 1  # still only the first
        by_kind = {
            row["recipient_kind"]: row["state"]
            for row in await _rows(owner_engine, school, unlinked["id"])
        }
        assert by_kind["parent"] == "skipped"

        # A due row whose class is really hours away is rescheduled,
        # not sent early (stale-due defence).
        r = await client.post(
            L, headers=w.sara, json=_body(w, start_in=timedelta(hours=6), title="Later")
        )
        assert r.status_code == 201, r.text
        later = r.json()
        async with owner_engine.begin() as conn:
            await set_context(conn, school.id, TEST_USER_ID)
            await conn.execute(
                text("UPDATE live_class_reminders SET due_at = now() WHERE session_id = :s"),
                {"s": later["id"]},
            )
        before = len(teacher_phone.received(fake))
        await deliver_all(app_engine, fake.transport())
        assert len(teacher_phone.received(fake)) == before
        starts = datetime.fromisoformat(later["starts_at"])
        assert all(
            row["state"] == "pending" and row["due_at"] == starts - timedelta(minutes=15)
            for row in await _rows(owner_engine, school, later["id"])
        )

        # Past start + grace: expired, never sent.
        async with owner_engine.begin() as conn:
            await set_context(conn, school.id, TEST_USER_ID)
            await conn.execute(
                text(
                    "UPDATE live_class_sessions SET starts_at = now() - interval '10 minutes',"
                    " ends_at = now() + interval '5 minutes' WHERE id = :s"
                ),
                {"s": later["id"]},
            )
            await conn.execute(
                text(
                    "UPDATE live_class_reminders SET due_at = now() - interval '25 minutes'"
                    " WHERE session_id = :s"
                ),
                {"s": later["id"]},
            )
        await deliver_all(app_engine, fake.transport())
        assert len(teacher_phone.received(fake)) == before
        assert all(
            row["state"] == "expired" for row in await _rows(owner_engine, school, later["id"])
        )


async def test_sent_reminder_requeues_when_class_moves(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    app_engine: AsyncEngine,
    two_schools: tuple[School, School],
    fake: FakePush,  # noqa: F811 (fixture)
    vapid_key: Any,  # noqa: F811 (fixture)
) -> None:
    school, _ = two_schools
    w = await _world(owner_engine, school)
    parent = await _parent_user(owner_engine, school, w.child)
    phone = Phone.new()
    await _add_phone(owner_engine, school, parent, phone)
    async with _flags_on(owner_engine, school, *FLAGS):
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
        made = r.json()
        await deliver_all(app_engine, fake.transport())
        assert len(phone.received(fake)) == 1

        # The class moves to tomorrow after the reminder went out:
        # the sent row re-queues at the new due time instead of the
        # family being left with a reminder for the old time.
        starts = datetime.now(UTC) + timedelta(days=1)
        r = await client.patch(
            f"{L}/{made['id']}",
            headers=w.sara,
            json=_patch_body(
                made,
                starts_at=starts.isoformat(),
                ends_at=(starts + timedelta(minutes=45)).isoformat(),
            ),
        )
        assert r.status_code == 200, r.text
        rows = await _rows(owner_engine, school, made["id"])
        parent_row = next(row for row in rows if row["recipient_user_id"] == parent)
        assert parent_row["state"] == "pending" and parent_row["sent_at"] is None
        assert parent_row["due_at"] == starts - timedelta(minutes=15)
        out = await deliver_all(app_engine, fake.transport())
        assert out["sent"] == 0 and len(phone.received(fake)) == 1  # not due yet


async def test_send_cap_stops_repeated_moves_repushing(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    app_engine: AsyncEngine,
    two_schools: tuple[School, School],
    fake: FakePush,  # noqa: F811 (fixture)
    vapid_key: Any,  # noqa: F811 (fixture)
) -> None:
    """Security cap: moving a class after its reminder went out
    re-queues it, but only up to MAX_SENDS attempted sends for the
    life of the (session, recipient) row — the fourth move must not
    push the parent again."""
    school, _ = two_schools
    w = await _world(owner_engine, school)
    parent = await _parent_user(owner_engine, school, w.child)
    phone = Phone.new()
    await _add_phone(owner_engine, school, parent, phone)
    async with _flags_on(owner_engine, school, *FLAGS):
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
        made = r.json()
        for send_no in range(1, MAX_SENDS + 2):
            out = await deliver_all(app_engine, fake.transport())
            assert out["errors"] == 0
            assert len(phone.received(fake)) == min(send_no, MAX_SENDS)
            # Move again to a start whose reminder is already due.
            starts = datetime.now(UTC) + timedelta(minutes=10 + send_no)
            r = await client.patch(
                f"{L}/{made['id']}",
                headers=w.sara,
                json=_patch_body(
                    made,
                    starts_at=starts.isoformat(),
                    ends_at=(starts + timedelta(minutes=45)).isoformat(),
                ),
            )
            assert r.status_code == 200, r.text
            made = r.json()
            row = next(
                row
                for row in await _rows(owner_engine, school, made["id"])
                if row["recipient_user_id"] == parent
            )
            assert row["send_count"] == min(send_no, MAX_SENDS)
            if send_no < MAX_SENDS:
                assert row["state"] == "pending"  # re-queued for the new time
            else:
                # Budget used up: the move does not re-queue the row.
                assert row["state"] == "sent"


async def test_purge_keeps_future_series_reminders(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    app_engine: AsyncEngine,
    two_schools: tuple[School, School],
) -> None:
    """QA blocker regression: the nightly purge keys on due_at, not
    created_at. A weekly series queues occurrences months ahead; its
    future reminders survive however old the rows are, while rows
    actually due long ago are still removed."""
    school, _ = two_schools
    w = await _world(owner_engine, school)
    async with _flags_on(owner_engine, school, *FLAGS):
        # One old class whose reminders were due 100 days ago: purged.
        r = await client.post(
            L,
            headers=w.sara,
            json=_body(w, audience="selected", student_ids=[w.child]),
        )
        assert r.status_code == 201, r.text
        old = r.json()
        # A 20-week series: the last occurrence is due ~19 weeks out.
        r = await client.post(
            L + "/series",
            headers=w.sara,
            json=_body(
                w,
                start_in=timedelta(days=1),
                audience="selected",
                student_ids=[w.child],
                occurrences=20,
            ),
        )
        assert r.status_code == 201, r.text
        occ = r.json()
        assert len(occ) == 20
        async with owner_engine.begin() as conn:
            await set_context(conn, school.id, TEST_USER_ID)
            # Every row was "created" 100 days ago (series booked long
            # ahead); only the old class is also due 100 days ago.
            await conn.execute(
                text("UPDATE live_class_reminders SET created_at = now() - interval '100 days'")
            )
            await conn.execute(
                text(
                    "UPDATE live_class_reminders"
                    " SET due_at = now() - interval '100 days' WHERE session_id = :s"
                ),
                {"s": old["id"]},
            )
        removed = await purge_old(app_engine)
        assert removed == 2  # the old class's parent + teacher rows
        assert await _rows(owner_engine, school, old["id"]) == []
        for made in occ:  # every future occurrence keeps its reminders
            rows = await _rows(owner_engine, school, made["id"])
            assert len(rows) == 2 and all(row["state"] == "pending" for row in rows)
