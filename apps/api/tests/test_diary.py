"""Phase 2 daily diary: one homework entry per section + subject + day.

A subject teacher writes only their assignment, the class teacher any subject of
their section, the office anywhere in branch scope; parents read their linked
child's section. Entries lock after the next day.
"""

from dataclasses import dataclass
from datetime import date, timedelta
from typing import Any
from uuid import UUID

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from tests.conftest import TEST_USER_ID, School, set_context
from tests.test_attendance_api import _flags_on, _h, _one, _user

pytestmark = pytest.mark.anyio

N = "/api/v1/diary"


@dataclass
class World:
    school: School
    sec_a: str  # branch 0; class teacher Nadia
    sec_b: str  # branch 0
    far_sec: str  # branch 1
    math: str
    english: str
    science: str  # exists, but not in class_subjects for either class
    child_a: str
    child_b: str
    sara: dict[str, str]  # subject teacher: section A + Math
    nadia: dict[str, str]  # class teacher of section A
    bilal: dict[str, str]  # teacher of nothing
    parent_a: dict[str, str]
    parent_b: dict[str, str]
    accountant: dict[str, str]  # no diary permissions
    principal_far: dict[str, str]  # all permissions, branch 1 only
    scoped_teacher: dict[str, str]  # diary.write branch 1 only; assigned sec_b + far_sec
    today: date


async def _world(owner: AsyncEngine, school: School) -> World:
    b0, b1 = school.branch_ids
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
        math = await _one(conn, "INSERT INTO subjects (name) VALUES ('Math') RETURNING id")
        english = await _one(conn, "INSERT INTO subjects (name) VALUES ('English') RETURNING id")
        science = await _one(conn, "INSERT INTO subjects (name) VALUES ('Science') RETURNING id")
        for class_id in (cls, far_cls):
            for subject_id in (math, english):
                await conn.execute(
                    text("INSERT INTO class_subjects (class_id, subject_id) VALUES (:c, :s)"),
                    {"c": class_id, "s": subject_id},
                )

        async def staff_user(
            role: str, branch: UUID, name: str, grant_branch: UUID | None = None
        ) -> tuple[UUID, UUID]:
            uid = await _user(conn, role, grant_branch)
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
        bilal_id, _ = await staff_user("teacher", b0, "Bilal")
        scoped_id, scoped_staff = await staff_user("teacher", b1, "Scoped", grant_branch=b1)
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
        far_sec = await _one(
            conn, "INSERT INTO sections (class_id, name) VALUES (:c, 'A') RETURNING id", c=far_cls
        )
        await conn.execute(
            text(
                "INSERT INTO teaching_assignments (staff_id, section_id, subject_id)"
                " VALUES (:st, :sec, :sub)"
            ),
            {"st": sara_staff, "sec": sec_a, "sub": math},
        )
        for section_id in (sec_b, far_sec):  # assigned in both branches
            await conn.execute(
                text(
                    "INSERT INTO teaching_assignments (staff_id, section_id, subject_id)"
                    " VALUES (:st, :sec, :sub)"
                ),
                {"st": scoped_staff, "sec": section_id, "sub": math},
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

        async def parent(child_id: str) -> dict[str, str]:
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
            return _h(school, uid)

        accountant_id = await _user(conn, "accountant")
        principal_far_id = await _user(conn, "principal", b1)
        return World(
            school=school,
            sec_a=str(sec_a),
            sec_b=str(sec_b),
            far_sec=str(far_sec),
            math=str(math),
            english=str(english),
            science=str(science),
            child_a=child_a,
            child_b=child_b,
            sara=_h(school, sara_id),
            nadia=_h(school, nadia_id),
            bilal=_h(school, bilal_id),
            parent_a=await parent(child_a),
            parent_b=await parent(child_b),
            accountant=_h(school, accountant_id),
            principal_far=_h(school, principal_far_id),
            scoped_teacher=_h(school, scoped_id),
            today=today,
        )


async def _put(
    client: httpx.AsyncClient,
    h: dict[str, str],
    w: World,
    section: str,
    subject: str,
    homework: str = "Read chapter 1",
    on: date | None = None,
    expected: Any = None,  # loaded entry: None = slot was empty
    **extra: Any,
) -> httpx.Response:
    return await client.put(
        N,
        headers=h,
        json={
            "section_id": section,
            "subject_id": subject,
            "entry_date": (on or w.today).isoformat(),
            "homework": homework,
            "expected": expected,
            **extra,
        },
    )


async def _items(client: httpx.AsyncClient, url: str, h: dict[str, str]) -> list[dict[str, Any]]:
    r = await client.get(url, headers=h, params={"page_size": 50})
    assert r.status_code == 200, f"{url}: {r.text}"
    return r.json()["items"]  # type: ignore[no-any-return]


async def test_flag_and_module_gating(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, b = two_schools
    w = await _world(owner_engine, a)
    parent_url = f"/api/v1/parent/children/{w.child_a}/diary"
    # module on, flag off (migration default): list, write and parent list all 403
    assert (await client.get(N, headers=_h(a))).status_code == 403
    assert (await _put(client, w.sara, w, w.sec_a, w.math)).status_code == 403
    assert (await client.get(parent_url, headers=w.parent_a)).status_code == 403
    assert (await client.get(N, headers={"Host": a.host})).status_code == 401

    async with _flags_on(owner_engine, a, "daily_diary", "parent_portal"):
        assert (await client.get(N, headers=_h(a))).status_code == 200
        assert (await client.get(parent_url, headers=w.parent_a)).status_code == 200
        # the other school is not piloted and has no module row: still 403
        assert (await client.get(N, headers=_h(b))).status_code == 403
        # module off beats flag on
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            await conn.execute(
                text("UPDATE tenant_modules SET enabled = false WHERE module_key = 'diary'")
            )
        assert (await client.get(N, headers=_h(a))).status_code == 403
        assert (await client.get(parent_url, headers=w.parent_a)).status_code == 403


async def test_teacher_writes_only_where_they_teach_and_upserts(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, "daily_diary", "parent_portal"):
        r = await _put(
            client, w.sara, w, w.sec_a, w.math, due_date=(w.today + timedelta(1)).isoformat()
        )
        assert r.status_code == 200, r.text
        entry = r.json()
        assert entry["editable"] is True and entry["author_name"] == "Sara"
        # saving the same section+subject+day edits the one entry, never a second
        loaded = {
            "homework": "Read chapter 1",
            "note": None,
            "due_date": (w.today + timedelta(1)).isoformat(),
        }
        r = await _put(
            client, w.sara, w, w.sec_a, w.math, homework="Read chapter 2", expected=loaded
        )
        assert r.status_code == 200 and r.json()["id"] == entry["id"]
        items = await _items(client, N, _h(a))
        assert len(items) == 1 and items[0]["homework"] == "Read chapter 2"
        # the class teacher writes any subject of her own section
        assert (await _put(client, w.nadia, w, w.sec_a, w.english)).status_code == 200
        # unassigned: another subject, another section, and a teacher of nothing
        assert (await _put(client, w.sara, w, w.sec_a, w.english)).status_code == 404
        assert (await _put(client, w.sara, w, w.sec_b, w.math)).status_code == 404
        assert (await _put(client, w.bilal, w, w.sec_a, w.math)).status_code == 404
        # a teacher's list is only the sections they teach
        await _put(client, _h(a), w, w.sec_b, w.math, homework="Office entry")
        sara_sections = {i["section_id"] for i in await _items(client, N, w.sara)}
        assert sara_sections == {w.sec_a}
        assert await _items(client, N, w.bilal) == []


async def test_office_branch_scope_and_no_permission(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, "daily_diary", "parent_portal"):
        # office (admin, all branches) writes anywhere; author is null (no staff record)
        r = await _put(client, _h(a), w, w.sec_b, w.math)
        assert r.status_code == 200 and r.json()["author_staff_id"] is None
        # a branch-1 principal writes/reads only branch 1
        assert (await _put(client, w.principal_far, w, w.sec_a, w.math)).status_code == 404
        assert (await _put(client, w.principal_far, w, w.far_sec, w.math)).status_code == 200
        far_items = await _items(client, N, w.principal_far)
        assert {i["section_id"] for i in far_items} == {w.far_sec}
        one = await client.get(f"{N}/{r.json()['id']}", headers=w.principal_far)
        assert one.status_code == 404  # branch 0 entry, outside scope
        # no diary permission at all
        assert (await client.get(N, headers=w.accountant)).status_code == 403
        assert (await _put(client, w.accountant, w, w.sec_a, w.math)).status_code == 403


async def test_parent_reads_only_linked_childs_section(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, "daily_diary", "parent_portal"):
        await _put(client, w.sara, w, w.sec_a, w.math)
        await _put(client, _h(a), w, w.sec_b, w.math, homework="Section B only")
        items = await _items(client, f"/api/v1/parent/children/{w.child_a}/diary", w.parent_a)
        assert {i["section_id"] for i in items} == {w.sec_a}
        assert "author_staff_id" not in items[0] and items[0]["author_name"] == "Sara"
        items_b = await _items(client, f"/api/v1/parent/children/{w.child_b}/diary", w.parent_b)
        assert {i["section_id"] for i in items_b} == {w.sec_b}
        # someone else's child is 404, and parents never write
        r = await client.get(f"/api/v1/parent/children/{w.child_b}/diary", headers=w.parent_a)
        assert r.status_code == 404
        ok = await client.get(f"/api/v1/parent/children/{w.child_a}/diary", headers=w.parent_a)
        assert ok.headers.get("cache-control") == "no-store"
        assert (await _put(client, w.parent_a, w, w.sec_a, w.math)).status_code == 403


async def test_edit_window_locks_after_next_day(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, "daily_diary", "parent_portal"):
        yesterday = w.today - timedelta(days=1)
        r = await _put(client, w.sara, w, w.sec_a, w.math, on=yesterday)
        assert r.status_code == 200 and r.json()["editable"] is True
        # two days ago is locked for teacher and office alike; future is refused
        locked = w.today - timedelta(days=2)
        assert (await _put(client, w.sara, w, w.sec_a, w.math, on=locked)).status_code == 409
        assert (await _put(client, _h(a), w, w.sec_a, w.math, on=locked)).status_code == 409
        future = w.today + timedelta(days=1)
        assert (await _put(client, w.sara, w, w.sec_a, w.math, on=future)).status_code == 422
        # due before the entry day is a validation error
        r = await _put(client, w.sara, w, w.sec_a, w.math, due_date=yesterday.isoformat())
        assert r.status_code == 422


async def test_cross_tenant_entry_is_invisible(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, b = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, "daily_diary", "parent_portal"):
        entry_id = (await _put(client, w.sara, w, w.sec_a, w.math)).json()["id"]
        # school B gets the module and the pilot flag too: still sees nothing of A
        async with owner_engine.begin() as conn:
            await set_context(conn, b.id, TEST_USER_ID)
            await conn.execute(
                text(
                    "INSERT INTO tenant_modules (tenant_id, module_key, enabled)"
                    " VALUES (:t, 'diary', true) ON CONFLICT DO NOTHING"
                ),
                {"t": b.id},
            )
            await conn.execute(
                text(
                    "INSERT INTO feature_flag_tenants (tenant_id, flag_key)"
                    " VALUES (:t, 'daily_diary') ON CONFLICT DO NOTHING"
                ),
                {"t": b.id},
            )
        assert await _items(client, N, _h(b)) == []
        assert (await client.get(f"{N}/{entry_id}", headers=_h(b))).status_code == 404
        assert (await _put(client, _h(b), w, w.sec_a, w.math)).status_code == 404


async def test_teacher_write_respects_branch_grant(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    """Security SEND BACK: an assignment alone is not enough; the diary.write
    grant must cover the section's branch."""
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, "daily_diary", "parent_portal"):
        # assigned sec_b (branch 0) + far_sec (branch 1), grant covers branch 1 only
        assert (await _put(client, w.scoped_teacher, w, w.sec_b, w.math)).status_code == 404
        assert (await _put(client, w.scoped_teacher, w, w.far_sec, w.math)).status_code == 200


async def test_subject_must_be_taught_in_class(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, "daily_diary", "parent_portal"):
        # Science exists but is not in class_subjects: office and the class
        # teacher (any-subject rule) both get 422, a taught subject still works
        assert (await _put(client, _h(a), w, w.sec_a, w.science)).status_code == 422
        assert (await _put(client, w.nadia, w, w.sec_a, w.science)).status_code == 422
        assert (await _put(client, w.nadia, w, w.sec_a, w.english)).status_code == 200


async def test_stale_diary_page_cannot_overwrite_a_correction(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, "daily_diary", "parent_portal"):
        due = (w.today + timedelta(days=1)).isoformat()
        loaded = {"homework": "Read chapter 1", "note": "Bring notebook", "due_date": due}
        r = await _put(client, w.sara, w, w.sec_a, w.math, note="Bring notebook", due_date=due)
        assert r.status_code == 200, r.text

        async def queue() -> list[Any]:
            async with owner_engine.begin() as conn:
                await set_context(conn, a.id, TEST_USER_ID)
                return list(
                    (
                        await conn.execute(
                            text(
                                "SELECT state, due_at, attempts FROM diary_notifications"
                                " ORDER BY recipient_user_id"
                            )
                        )
                    ).all()
                )

        assert await queue()  # parent_a rings for section A today

        # The class teacher corrects the entry while Sara's page stays open.
        r = await _put(
            client,
            w.nadia,
            w,
            w.sec_a,
            w.math,
            homework="Read chapter 2",
            note="Bring colours",
            expected=loaded,
        )
        assert r.status_code == 200, r.text
        # Clear the queue so a refusal that queued a push would show.
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            await conn.execute(text("DELETE FROM diary_notifications"))

        # Sara's stale Save (and a repeat of it) refuses whole: the
        # correction stands, her typed text is not written, no push queues.
        for _ in range(2):
            r = await _put(
                client,
                w.sara,
                w,
                w.sec_a,
                w.math,
                homework="Read chapter 1 again",
                expected=loaded,
            )
            assert r.status_code == 409, r.text
            assert r.json()["detail"] == ("someone else changed this diary entry; reload the page")
        items = await _items(client, N, _h(a))
        assert [(i["homework"], i["note"], i["due_date"]) for i in items] == [
            ("Read chapter 2", "Bring colours", None)
        ]
        assert await queue() == []

        # A page that loaded an empty slot cannot create over an entry
        # written since (office wrote English; Nadia's page was empty).
        assert (await _put(client, _h(a), w, w.sec_a, w.english)).status_code == 200
        r = await _put(client, w.nadia, w, w.sec_a, w.english, homework="Stale create")
        assert r.status_code == 409, r.text
        # Nor can a page that loaded an entry edit a slot that is empty.
        r = await _put(client, _h(a), w, w.sec_b, w.math, expected=loaded)
        assert r.status_code == 409, r.text
        assert {i["section_id"] for i in await _items(client, N, _h(a))} == {w.sec_a}

        # Missing expected is a blind save: 422, nothing written.
        r = await client.put(
            N,
            headers=w.sara,
            json={
                "section_id": w.sec_a,
                "subject_id": w.math,
                "entry_date": w.today.isoformat(),
                "homework": "Blind save",
            },
        )
        assert r.status_code == 422, r.text
        assert "Blind save" not in {i["homework"] for i in await _items(client, N, _h(a))}

        # No existence leak: callers who may not write this slot get the
        # same 404/403 as before, never the 409 that reveals an entry.
        assert (await _put(client, w.bilal, w, w.sec_a, w.math)).status_code == 404
        assert (await _put(client, w.principal_far, w, w.sec_a, w.math)).status_code == 404
        assert (await _put(client, w.accountant, w, w.sec_a, w.math)).status_code == 403
        # Window checks still win over the compare: a future day is 422
        # even when the loaded fields could not match anything.
        future = w.today + timedelta(days=1)
        r = await _put(client, w.sara, w, w.sec_a, w.math, on=future, expected=loaded)
        assert r.status_code == 422, r.text

        # Reloaded, Sara saves fine; expected is stripped like the write
        # fields, so padded loaded text still compares like-for-like.
        padded = {"homework": "  Read chapter 2 ", "note": " Bring colours", "due_date": None}
        r = await _put(
            client, w.sara, w, w.sec_a, w.math, homework="Read chapter 3", expected=padded
        )
        assert r.status_code == 200, r.text
        assert r.json()["homework"] == "Read chapter 3" and r.json()["note"] is None
