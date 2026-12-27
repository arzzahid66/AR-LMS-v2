"""M5 announcements: targeted office notices for parents and staff.

Two branches, two sections in one class, parents linked to different children, a class
teacher and a teacher of nothing: exactly the targeted people see each notice.
"""

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from tests.conftest import TEST_USER_ID, School, set_context
from tests.test_attendance_api import _flags_on, _h, _one, _user

pytestmark = pytest.mark.anyio

N = "/api/v1/announcements"
P = "/api/v1/parent/announcements"


@dataclass
class World:
    school: School
    class_id: str  # branch 0, sections A and B
    sec_a: str
    sec_b: str
    far_class: str  # branch 1
    far_sec: str
    child_a: str
    child_b: str
    child_far: str
    parent_a: dict[str, str]
    parent_b: dict[str, str]
    parent_far: dict[str, str]
    parent_both: dict[str, str]  # child_a + child_far
    teacher_a: dict[str, str]  # class teacher of section A, staff in branch 0
    teacher_none: dict[str, str]  # staff in branch 0, teaches nothing
    accountant: dict[str, str]
    principal_far: dict[str, str]  # all permissions, branch 1 only
    viewer: dict[str, str]  # custom role: announcements.view only, all branches


async def _sql(owner: AsyncEngine, school: School, sql: str, **params: object) -> Any:
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        result = await conn.execute(text(sql), params)
        return result.scalar_one_or_none() if result.returns_rows else None


async def _world(owner: AsyncEngine, school: School) -> World:
    b0, b1 = school.branch_ids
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

        async def staff_user(role: str, branch: UUID, name: str) -> tuple[UUID, UUID]:
            uid = await _user(conn, role, branch if role == "principal" else None)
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

        teacher_a_id, teacher_a_staff = await staff_user("teacher", b0, "Nadia")
        teacher_none_id, _ = await staff_user("teacher", b0, "Bilal")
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

        async def parent(children: list[str]) -> dict[str, str]:
            uid = await _user(conn, "parent")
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
            return _h(school, uid)

        accountant_id = await _user(conn, "accountant")
        principal_far_id = await _user(conn, "principal", b1)
        # a view-only custom role, all branches
        role_id = await _one(
            conn,
            "INSERT INTO roles (key, name, is_system) VALUES ('notice_viewer', 'Viewer', false)"
            " RETURNING id",
        )
        await conn.execute(
            text(
                "INSERT INTO role_permissions (role_id, permission_key)"
                " VALUES (:r, 'announcements.view')"
            ),
            {"r": role_id},
        )
        viewer_id = uuid4()
        await conn.execute(
            text(
                "INSERT INTO users (id, username, password_hash)"
                " VALUES (:id, :u, '$argon2id$unused')"
            ),
            {"id": viewer_id, "u": f"viewer-{viewer_id.hex[:8]}"},
        )
        await conn.execute(
            text("INSERT INTO user_roles (user_id, role_id) VALUES (:u, :r)"),
            {"u": viewer_id, "r": role_id},
        )
        return World(
            school=school,
            class_id=str(cls),
            sec_a=str(sec_a),
            sec_b=str(sec_b),
            far_class=str(far_cls),
            far_sec=str(far_sec),
            child_a=child_a,
            child_b=child_b,
            child_far=child_far,
            parent_a=await parent([child_a]),
            parent_b=await parent([child_b]),
            parent_far=await parent([child_far]),
            parent_both=await parent([child_a, child_far]),
            teacher_a=_h(school, teacher_a_id),
            teacher_none=_h(school, teacher_none_id),
            accountant=_h(school, accountant_id),
            principal_far=_h(school, principal_far_id),
            viewer=_h(school, viewer_id),
        )


async def _post(
    client: httpx.AsyncClient, h: dict[str, str], title: str, **audience: Any
) -> httpx.Response:
    return await client.post(
        N, headers=h, json={"title": title, "body": f"Body of {title}", **audience}
    )


async def _titles(client: httpx.AsyncClient, url: str, h: dict[str, str]) -> set[str]:
    r = await client.get(url, headers=h, params={"page_size": 50})
    assert r.status_code == 200, f"{url}: {r.text}"
    return {item["title"] for item in r.json()["items"]}


async def _seed_notices(client: httpx.AsyncClient, w: World) -> dict[str, str]:
    """One published notice per audience shape, plus a scheduled school-wide one."""
    h, b0, b1 = _h(w.school), str(w.school.branch_ids[0]), str(w.school.branch_ids[1])
    future = (datetime.now(UTC) + timedelta(days=1)).isoformat()
    shapes: dict[str, dict[str, Any]] = {
        "school": {"audience_type": "all"},
        "branch0": {"audience_type": "all", "branch_id": b0},
        "branch1": {"audience_type": "all", "branch_id": b1},
        "class5": {"audience_type": "class", "class_id": w.class_id},
        "secA": {"audience_type": "section", "section_id": w.sec_a},
        "secB": {"audience_type": "section", "section_id": w.sec_b},
        "secFar": {"audience_type": "section", "section_id": w.far_sec},
        "parents": {"audience_type": "role", "audience_role": "parent"},
        "parents1": {"audience_type": "role", "audience_role": "parent", "branch_id": b1},
        "teachers": {"audience_type": "role", "audience_role": "teacher"},
        "teachers1": {"audience_type": "role", "audience_role": "teacher", "branch_id": b1},
        "students": {"audience_type": "role", "audience_role": "student"},
        "scheduled": {"audience_type": "all", "publish_at": future},
    }
    ids = {}
    for title, audience in shapes.items():
        r = await _post(client, h, title, **audience)
        assert r.status_code == 201, f"{title}: {r.text}"
        ids[title] = r.json()["id"]
    return ids


async def test_flag_and_module_gating(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, b = two_schools
    w = await _world(owner_engine, a)
    # module on, flag off (migration default): office, inbox and parent lists all 403
    for url, h in ((N, _h(a)), (f"{N}/mine", w.teacher_a), (P, w.parent_a)):
        assert (await client.get(url, headers=h)).status_code == 403, url
    assert (await _post(client, _h(a), "x", audience_type="all")).status_code == 403
    # no token is 401, never a leak of the gate order
    assert (await client.get(N, headers={"Host": a.host})).status_code == 401

    async with _flags_on(owner_engine, a, "announcements", "parent_portal"):
        assert (await client.get(N, headers=_h(a))).status_code == 200
        assert (await client.get(P, headers=w.parent_a)).status_code == 200
        # the other school is not piloted and has no module row: still 403
        assert (await client.get(N, headers=_h(b))).status_code == 403
        # module off beats flag on, and data would be kept
        await _sql(
            owner_engine,
            a,
            "UPDATE tenant_modules SET enabled = false WHERE module_key = 'announcements'",
        )
        assert (await client.get(N, headers=_h(a))).status_code == 403
        assert (await client.get(P, headers=w.parent_a)).status_code == 403
        await _sql(
            owner_engine,
            a,
            "UPDATE tenant_modules SET enabled = true WHERE module_key = 'announcements'",
        )
        assert (await client.get(N, headers=_h(a))).status_code == 200


async def test_crud_validation_pagination_audit(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    h = _h(a)
    async with _flags_on(owner_engine, a, "announcements", "parent_portal"):
        created = await _post(client, h, "  Winter break  ", audience_type="all")
        assert created.status_code == 201, created.text
        row = created.json()
        assert row["title"] == "Winter break" and row["is_published"] is True
        assert row["branch_id"] is None and row["class_name"] is None
        assert (await client.get(f"{N}/{row['id']}", headers=h)).json() == row

        # audience shape: exactly the fields of the chosen type
        bad_bodies = [
            {"title": "t", "body": "b", "audience_type": "class"},  # no class_id
            {"title": "t", "body": "b", "audience_type": "all", "class_id": w.class_id},
            {
                "title": "t",
                "body": "b",
                "audience_type": "section",
                "section_id": w.sec_a,
                "branch_id": str(a.branch_ids[0]),
            },  # branch is derived, never sent
            {"title": "t", "body": "b", "audience_type": "role"},  # no role
            {"title": " ", "body": "b", "audience_type": "all"},
            {"title": "t", "body": "x" * 5001, "audience_type": "all"},
            {
                "title": "t",
                "body": "b",
                "audience_type": "all",
                "publish_at": "2026-12-28T09:00:00",
            },  # naive: no timezone
            {"title": "t", "body": "b", "audience_type": "everyone"},
        ]
        for body in bad_bodies:
            r = await client.post(N, headers=h, json=body)
            assert r.status_code == 422, (body, r.text)
        # unknown role key is the caller's typo: 422; unknown target ids: 404
        r = await _post(client, h, "t", audience_type="role", audience_role="no-such-role")
        assert r.status_code == 422
        ghost = str(uuid4())
        for audience in (
            {"audience_type": "all", "branch_id": ghost},
            {"audience_type": "class", "class_id": ghost},
            {"audience_type": "section", "section_id": ghost},
        ):
            assert (await _post(client, h, "t", **audience)).status_code == 404, audience

        # derived branch/class on a section notice
        sec = await _post(client, h, "Sec A trip", audience_type="section", section_id=w.sec_a)
        assert sec.status_code == 201, sec.text
        assert sec.json()["branch_id"] == str(a.branch_ids[0])
        assert sec.json()["class_id"] == w.class_id and sec.json()["section_name"] == "A"

        # edit: full replace, publish_at kept when null, retarget works
        edited = await client.put(
            f"{N}/{row['id']}",
            headers=h,
            json={
                "title": "Winter break extended",
                "body": "One more day",
                "audience_type": "class",
                "class_id": w.class_id,
            },
        )
        assert edited.status_code == 200, edited.text
        assert edited.json()["audience_type"] == "class"
        assert edited.json()["publish_at"] == row["publish_at"]

        # list: newest first, filters, pagination shape
        for i in range(3):
            assert (await _post(client, h, f"notice-{i}", audience_type="all")).status_code == 201
        page1 = (await client.get(N, headers=h, params={"page_size": 2})).json()
        assert page1["total"] == 5 and len(page1["items"]) == 2 and page1["page"] == 1
        page3 = (await client.get(N, headers=h, params={"page": 3, "page_size": 2})).json()
        assert len(page3["items"]) == 1
        only_class = (await client.get(N, headers=h, params={"audience_type": "class"})).json()
        assert [i["title"] for i in only_class["items"]] == ["Winter break extended"]
        assert (await client.get(N, headers=h, params={"page_size": 201})).status_code == 422

        # delete, then it is gone everywhere; audit kept insert/update/delete with the actor
        assert (await client.delete(f"{N}/{row['id']}", headers=h)).status_code == 204
        assert (await client.get(f"{N}/{row['id']}", headers=h)).status_code == 404
        assert (await client.delete(f"{N}/{row['id']}", headers=h)).status_code == 404
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id)
            log = (
                await conn.execute(
                    text(
                        "SELECT action, actor_user_id FROM audit_log"
                        " WHERE table_name = 'announcements' AND row_id = :id ORDER BY id"
                    ),
                    {"id": row["id"]},
                )
            ).all()
        assert [(r.action, r.actor_user_id) for r in log] == [
            ("INSERT", a.user_id),
            ("UPDATE", a.user_id),
            ("DELETE", a.user_id),
        ]


async def test_permissions_and_branch_scope(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, "announcements", "parent_portal"):
        ids = await _seed_notices(client, w)
        # seeded defaults hold no announcements permission: office routes are 403
        for h in (w.teacher_a, w.accountant, w.parent_a):
            assert (await client.get(N, headers=h)).status_code == 403
            assert (await _post(client, h, "x", audience_type="all")).status_code == 403
        # view-only custom role reads but cannot write
        assert (await client.get(N, headers=w.viewer)).status_code == 200
        assert (await _post(client, w.viewer, "x", audience_type="all")).status_code == 403
        assert (await client.delete(f"{N}/{ids['school']}", headers=w.viewer)).status_code == 403
        # parents never reach the staff inbox; office never reaches the parent list
        assert (await client.get(f"{N}/mine", headers=w.parent_a)).status_code == 403
        assert (await client.get(P, headers=_h(a))).status_code == 403

        # branch-1 principal: school-wide + branch-1 notices only, never branch 0's
        seen = await _titles(client, N, w.principal_far)
        assert seen == {
            "school",
            "branch1",
            "secFar",
            "parents",
            "parents1",
            "teachers",
            "teachers1",
            "students",
            "scheduled",
        }
        for title in ("branch0", "class5", "secA"):
            r = await client.get(f"{N}/{ids[title]}", headers=w.principal_far)
            assert r.status_code == 404, title
            r = await client.delete(f"{N}/{ids[title]}", headers=w.principal_far)
            assert r.status_code == 404, title
        # cannot post school-wide (403) or into branch 0 (404); own branch works
        r = await _post(client, w.principal_far, "x", audience_type="all")
        assert r.status_code == 403
        r = await _post(client, w.principal_far, "x", audience_type="section", section_id=w.sec_a)
        assert r.status_code == 404
        r = await _post(
            client,
            w.principal_far,
            "far notice",
            audience_type="section",
            section_id=w.far_sec,
        )
        assert r.status_code == 201, r.text
        # an edit may not move a notice out of the caller's branches
        r = await client.put(
            f"{N}/{ids['secFar']}",
            headers=w.principal_far,
            json={"title": "moved", "body": "b", "audience_type": "section", "section_id": w.sec_a},
        )
        assert r.status_code == 404
        # list filter naming another branch is 404, not an empty page
        r = await client.get(N, headers=w.principal_far, params={"branch_id": str(a.branch_ids[0])})
        assert r.status_code == 404


async def test_audience_matrix(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, b = two_schools
    w = await _world(owner_engine, a)
    other = await _world(owner_engine, b)
    async with (
        _flags_on(owner_engine, a, "announcements", "parent_portal"),
        _flags_on(owner_engine, b, "announcements", "parent_portal"),
    ):
        await _seed_notices(client, w)
        # parents: school-wide + own branch + own class/section + role=parent; scheduled hidden
        assert await _titles(client, P, w.parent_a) == {
            "school",
            "branch0",
            "class5",
            "secA",
            "parents",
        }
        assert await _titles(client, P, w.parent_b) == {
            "school",
            "branch0",
            "class5",
            "secB",
            "parents",
        }
        assert await _titles(client, P, w.parent_far) == {
            "school",
            "branch1",
            "secFar",
            "parents",
            "parents1",
        }
        assert await _titles(client, P, w.parent_both) == {
            "school",
            "branch0",
            "branch1",
            "class5",
            "secA",
            "secFar",
            "parents",
            "parents1",
        }
        # per-child narrows to that child; another family's child is 404
        per_child = f"/api/v1/parent/children/{w.child_a}/announcements"
        assert await _titles(client, per_child, w.parent_both) == {
            "school",
            "branch0",
            "class5",
            "secA",
            "parents",
        }
        r = await client.get(per_child, headers=w.parent_b)
        assert r.status_code == 404
        r = await client.get(P, headers=w.parent_a)
        assert r.headers["cache-control"] == "no-store"

        # staff inbox: class teacher gets her class/section; a teacher of nothing does not
        assert await _titles(client, f"{N}/mine", w.teacher_a) == {
            "school",
            "branch0",
            "class5",
            "secA",
            "teachers",
        }
        assert await _titles(client, f"{N}/mine", w.teacher_none) == {
            "school",
            "branch0",
            "teachers",
        }
        # a role held only at another branch does not widen a branch role notice:
        # staff in branch 0, accountant grant scoped to branch 1 only
        b0, b1 = a.branch_ids
        for title, audience in (
            ("accountants", {"audience_type": "role", "audience_role": "accountant"}),
            (
                "accountants0",
                {"audience_type": "role", "audience_role": "accountant", "branch_id": str(b0)},
            ),
        ):
            assert (await _post(client, _h(a), title, **audience)).status_code == 201
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            scoped_id = await _user(conn, "accountant", b1)
            await conn.execute(
                text(
                    "INSERT INTO staff (user_id, branch_id, employee_no, name)"
                    " VALUES (:u, :b, 'E-scoped', 'Scoped')"
                ),
                {"u": scoped_id, "b": b0},
            )
        assert await _titles(client, f"{N}/mine", _h(a, scoped_id)) == {
            "school",
            "branch0",
            "accountants",
        }
        # the office sees the scheduled one, marked unpublished
        office = (await client.get(N, headers=_h(a), params={"page_size": 50})).json()
        scheduled = [i for i in office["items"] if i["title"] == "scheduled"]
        assert scheduled and scheduled[0]["is_published"] is False

        # cross-school: nothing of school A exists for school B, by list or by id
        assert await _titles(client, N, _h(b)) == set()
        assert await _titles(client, P, other.parent_a) == set()
        an_id = office["items"][0]["id"]
        assert (await client.get(f"{N}/{an_id}", headers=_h(b))).status_code == 404
        assert (await client.delete(f"{N}/{an_id}", headers=_h(b))).status_code == 404
        r = await _post(client, _h(b), "x", audience_type="section", section_id=w.sec_a)
        assert r.status_code == 404

        # enrollment ended / guardian link removed: targeted notices hide at once,
        # school-wide ones stay (they target every parent of the school)
        await _sql(
            owner_engine,
            a,
            "UPDATE enrollments SET status = 'left' WHERE student_id = :s",
            s=w.child_a,
        )
        assert await _titles(client, P, w.parent_a) == {"school", "branch0", "parents"}
        await _sql(
            owner_engine,
            a,
            "DELETE FROM student_guardians WHERE student_id = :s",
            s=w.child_a,
        )
        assert await _titles(client, P, w.parent_a) == {"school", "parents"}
