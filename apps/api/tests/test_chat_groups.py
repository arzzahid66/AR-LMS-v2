"""Messages groups: office-started individual / class-parents / teachers /
custom conversations, search, participants, polling, unread/seen.

The office may start at any time (quiet hours never apply to it);
parents/teachers reply live in groups they belong to; membership is
the eligibility and removal cuts access at once.
"""

from typing import Any

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from tests.conftest import TEST_USER_ID, School, set_context
from tests.test_attendance_api import _flags_on
from tests.test_chat import FLAGS, N, World, _world

pytestmark = pytest.mark.anyio


async def _search(
    client: httpx.AsyncClient, headers: dict[str, str], q: str, type_: str
) -> list[dict[str, Any]]:
    resp = await client.get(f"{N}/search", headers=headers, params={"q": q, "type": type_})
    assert resp.status_code == 200, resp.text
    return resp.json()


async def _create(
    client: httpx.AsyncClient, headers: dict[str, str], body: dict[str, Any]
) -> httpx.Response:
    return await client.post(f"{N}/groups", headers=headers, json=body)


async def test_search_parents_teachers_classes_and_permissions(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    admin = a.headers()
    async with _flags_on(owner_engine, a, *FLAGS):
        by_parent = await _search(client, admin, "Aslam", "parents")
        assert {r["user_id"] for r in by_parent}  # both guardians share the name
        assert all(r["kind"] == "parent" for r in by_parent)
        by_child = await _search(client, admin, "Ali", "parents")
        assert len(by_child) >= 2
        assert "Grade 5" in by_child[0]["subtitle"]
        by_class = await _search(client, admin, "Grade 5", "parents")
        assert len(by_class) >= 2
        teachers = await _search(client, admin, "Sara", "teachers")
        assert [t["name"] for t in teachers] == ["Sara"]
        classes = await _search(client, admin, "Grade", "classes")
        kinds = {c["kind"] for c in classes}
        assert kinds == {"class", "section"}
        assert max(c["parent_count"] for c in classes) >= 1
        # Only the office searches: teacher and accountant are refused.
        for headers in (w.sara, w.accountant, w.parent_a):
            resp = await client.get(
                f"{N}/search", headers=headers, params={"q": "Ali", "type": "parents"}
            )
            assert resp.status_code == 403


async def test_individual_office_starts_anytime_parent_replies_poll_seen(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w: World = await _world(owner_engine, a)
    admin = a.headers()
    # Quiet hours covering almost the whole day: office still not quiet.
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await conn.execute(
            text(
                "INSERT INTO chat_settings (quiet_enabled, office_days, office_start,"
                " office_end) VALUES (true, '1,2,3,4,5,6,7', '00:00', '00:01')"
                " ON CONFLICT (tenant_id) DO UPDATE SET quiet_enabled = true,"
                " office_days = '1,2,3,4,5,6,7', office_start = '00:00',"
                " office_end = '00:01'"
            )
        )
    async with _flags_on(owner_engine, a, *FLAGS):
        resp = await _create(
            client,
            admin,
            {
                "kind": "individual",
                "participants": [{"user_id": str(w.parent_a_id), "kind": "parent"}],
                "first_message": "Assalamualaikum, kal meeting hai.",
            },
        )
        assert resp.status_code == 201, resp.text
        group = resp.json()
        assert group["conversation_kind"] == "group"
        assert group["group_kind"] == "individual"
        assert group["participant_count"] == 2
        assert group["unread_count"] == 0
        cid = group["id"]

        # Re-opening the same individual thread reuses it.
        again = await _create(
            client,
            admin,
            {
                "kind": "individual",
                "participants": [{"user_id": str(w.parent_a_id), "kind": "parent"}],
            },
        )
        assert again.status_code == 200 and again.json()["id"] == cid

        # Parent sees it with one unread, office message not quiet.
        mine = await client.get("/api/v1/parent/chat/groups", headers=w.parent_a)
        assert mine.status_code == 200, mine.text
        assert [g["id"] for g in mine.json()] == [cid]
        assert mine.json()[0]["unread_count"] == 1
        msgs = await client.get(f"/api/v1/parent/chat/groups/{cid}/messages", headers=w.parent_a)
        assert msgs.json()[0]["quiet"] is False
        assert msgs.json()[0]["sender_kind"] == "office"

        # Parent reads (seen for office) and replies live.
        read = await client.post(
            f"/api/v1/parent/chat/groups/{cid}/read", headers=w.parent_a, json={}
        )
        assert read.json()["unread_count"] == 0
        reply = await client.post(
            f"/api/v1/parent/chat/groups/{cid}/messages",
            headers=w.parent_a,
            json={"body": "Waalaikum assalam, theek hai."},
        )
        assert reply.status_code == 201, reply.text

        # Office poll since seq 1 returns only the reply; unread = 1.
        poll = await client.get(
            f"{N}/conversations/{cid}/poll", headers=admin, params={"since_seq": 1}
        )
        assert poll.status_code == 200, poll.text
        assert [m["seq"] for m in poll.json()["messages"]] == [2]
        assert poll.json()["unread_count"] == 1
        assert poll.json()["last_seq"] == 2
        # Seen: parent read seq 1, so office's message shows seen_count 1.
        thread = await client.get(f"{N}/conversations/{cid}/messages", headers=admin)
        first = thread.json()[0]
        assert first["read_by_other"] is True and first["seen_count"] == 1
        summary = await client.get(f"{N}/unread-summary", headers=admin)
        assert summary.json()["total_unread"] >= 1


async def test_class_parents_broadcast_and_teachers_group(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    admin = a.headers()
    async with _flags_on(owner_engine, a, *FLAGS):
        classes = await _search(client, admin, "Grade 5", "classes")
        section = next(c for c in classes if c["kind"] == "section" and "A" in c["name"])
        resp = await _create(
            client,
            admin,
            {
                "kind": "class_parents",
                "class_id": section["class_id"],
                "section_id": section["section_id"],
                "first_message": "Kal school band hai.",
            },
        )
        assert resp.status_code == 201, resp.text
        group = resp.json()
        assert group["title"].endswith("parents")
        assert group["participant_count"] == 2  # office + section A parent
        cid = group["id"]
        # Section B parent is not a member.
        other = await client.get("/api/v1/parent/chat/groups", headers=w.parent_b)
        assert other.json() == []
        assert (
            await client.get(f"/api/v1/parent/chat/groups/{cid}", headers=w.parent_b)
        ).status_code == 404
        # Member parent replies; office polls it.
        reply = await client.post(
            f"/api/v1/parent/chat/groups/{cid}/messages",
            headers=w.parent_a,
            json={"body": "Shukriya."},
        )
        assert reply.status_code == 201, reply.text
        poll = await client.get(
            f"{N}/conversations/{cid}/poll", headers=admin, params={"since_seq": 1}
        )
        assert [m["body"] for m in poll.json()["messages"]] == ["Shukriya."]

        # Teachers of section A: Nadia (class) + Sara (subject), not Bilal.
        resp = await _create(
            client,
            admin,
            {
                "kind": "teachers",
                "class_id": section["class_id"],
                "section_id": section["section_id"],
                "first_message": "Staff meeting 2 baje.",
            },
        )
        assert resp.status_code == 201, resp.text
        teachers_group = resp.json()
        assert teachers_group["participant_count"] == 3
        tcid = teachers_group["id"]
        inbox = await client.get(f"{N}/conversations", headers=w.sara)
        assert tcid in [c["id"] for c in inbox.json()]
        bilal_inbox = await client.get(f"{N}/conversations", headers=w.bilal)
        assert tcid not in [c["id"] for c in bilal_inbox.json()]
        sent = await client.post(
            f"{N}/conversations/{tcid}/messages",
            headers=w.sara,
            json={"body": "Main aa jaungi."},
        )
        assert sent.status_code == 201, sent.text
        assert sent.json()["message"]["sender_kind"] == "teacher"
        assert sent.json()["message"]["sender_name"] == "Sara"
        # Teachers cannot create groups or change membership.
        assert (
            await _create(client, w.sara, {"kind": "custom", "title": "X", "participants": []})
        ).status_code == 403


async def test_custom_add_remove_participants(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    admin = a.headers()
    async with _flags_on(owner_engine, a, *FLAGS):
        resp = await _create(
            client,
            admin,
            {
                "kind": "custom",
                "title": "Trip planning",
                "participants": [
                    {"user_id": str(w.parent_a_id), "kind": "parent"},
                    {"user_id": str(w.sara_id), "kind": "teacher"},
                ],
                "first_message": "Trip ki planning yahan hogi.",
            },
        )
        assert resp.status_code == 201, resp.text
        cid = resp.json()["id"]
        people = await client.get(f"{N}/groups/{cid}/participants", headers=admin)
        assert {p["kind"] for p in people.json() if p["is_active"]} == {
            "office",
            "parent",
            "teacher",
        }
        # Remove the parent: access ends at once.
        removed = await client.delete(
            f"{N}/groups/{cid}/participants/{w.parent_a_id}", headers=admin
        )
        assert removed.status_code == 200, removed.text
        assert (
            await client.get(f"/api/v1/parent/chat/groups/{cid}", headers=w.parent_a)
        ).status_code == 404
        # Add them back (explicit add reactivates).
        added = await client.post(
            f"{N}/groups/{cid}/participants",
            headers=admin,
            json={"participants": [{"user_id": str(w.parent_a_id), "kind": "parent"}]},
        )
        assert added.status_code == 200, added.text
        assert (
            await client.get(f"/api/v1/parent/chat/groups/{cid}", headers=w.parent_a)
        ).status_code == 200
        # Ineligible participant (accountant as teacher) is refused.
        bad = await client.post(
            f"{N}/groups/{cid}/participants",
            headers=admin,
            json={"participants": [{"user_id": str(w.parent_a_id), "kind": "teacher"}]},
        )
        assert bad.status_code == 404


async def test_group_report_block_moderation(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    admin = a.headers()
    async with _flags_on(owner_engine, a, *FLAGS):
        resp = await _create(
            client,
            admin,
            {
                "kind": "individual",
                "participants": [{"user_id": str(w.parent_a_id), "kind": "parent"}],
                "first_message": "Hello",
            },
        )
        cid = resp.json()["id"]
        report = await client.post(
            f"/api/v1/parent/chat/groups/{cid}/report",
            headers=w.parent_a,
            json={"reason": "Please check this thread"},
        )
        assert report.status_code == 201, report.text
        moderation = await client.get(f"{N}/moderation/conversations", headers=admin)
        assert cid in [c["id"] for c in moderation.json()]
        reports = await client.get(f"{N}/moderation/reports", headers=admin)
        assert any(r["conversation_id"] == cid for r in reports.json())
        blocked = await client.post(
            f"{N}/conversations/{cid}/block", headers=admin, json={"reason": "Paused"}
        )
        assert blocked.status_code == 200, blocked.text
        sent = await client.post(
            f"/api/v1/parent/chat/groups/{cid}/messages",
            headers=w.parent_a,
            json={"body": "Still here?"},
        )
        assert sent.status_code == 409
        unblocked = await client.post(f"{N}/conversations/{cid}/unblock", headers=admin)
        assert unblocked.status_code == 200, unblocked.text


async def test_flag_off_and_cross_tenant_isolation(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, b = two_schools
    w = await _world(owner_engine, a)
    admin = a.headers()
    # Flag off: search + create refused even for the office.
    assert (
        await client.get(f"{N}/search", headers=admin, params={"q": "Ali", "type": "parents"})
    ).status_code == 403
    assert (
        await _create(
            client,
            admin,
            {
                "kind": "individual",
                "participants": [{"user_id": str(w.parent_a_id), "kind": "parent"}],
            },
        )
    ).status_code == 403
    async with _flags_on(owner_engine, a, *FLAGS):
        resp = await _create(
            client,
            admin,
            {
                "kind": "individual",
                "participants": [{"user_id": str(w.parent_a_id), "kind": "parent"}],
                "first_message": "Private to school A",
            },
        )
        assert resp.status_code == 201, resp.text
        cid = resp.json()["id"]
        # School B's office cannot see school A's group (RLS + scope).
        async with owner_engine.begin() as conn:
            await set_context(conn, b.id, TEST_USER_ID)
            await conn.execute(
                text(
                    "INSERT INTO tenant_modules (tenant_id, module_key, enabled)"
                    " VALUES (:t, 'chat', true) ON CONFLICT DO NOTHING"
                ),
                {"t": b.id},
            )
        async with _flags_on(owner_engine, b, *FLAGS):
            assert (
                await client.get(f"{N}/conversations/{cid}", headers=b.headers())
            ).status_code == 404
            assert (
                await client.get(f"{N}/groups/{cid}/participants", headers=b.headers())
            ).status_code == 404
            found = await _search(client, b.headers(), "Aslam", "parents")
            assert found == []
