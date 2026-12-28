"""Phase 2 ID cards + QR attendance: signed tokens, gate scans, attendance writes."""

import hashlib
from dataclasses import dataclass
from datetime import date, timedelta
from typing import Any
from uuid import UUID

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.modules.idcards.common import manual_code_hash, normalize_manual_code
from tests.conftest import TEST_USER_ID, School, set_context
from tests.test_attendance_api import _flags_on, _h, _one, _user

pytestmark = pytest.mark.anyio

N = "/api/v1/idcards"
FLAG = "id_cards_qr"


@dataclass
class World:
    school: School
    b0: str
    b1: str
    section: str
    child_a: str
    child_b: str
    far_child: str
    staff_id: str  # a teacher with a staff record in branch 0
    admin: dict[str, str]
    gate: dict[str, str]  # teacher role, branch 0 only: scan only (F4)
    accountant: dict[str, str]  # no idcards permissions
    principal_far: dict[str, str]  # all permissions, branch 1 only
    today: date


async def _world(owner: AsyncEngine, school: School, *, module_on: bool = True) -> World:
    b0, b1 = school.branch_ids
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        if module_on:
            await conn.execute(
                text(
                    "INSERT INTO tenant_modules (tenant_id, module_key, enabled)"
                    " VALUES (:t, 'idcards', true) ON CONFLICT DO NOTHING"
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
        section = await _one(
            conn, "INSERT INTO sections (class_id, name) VALUES (:c, 'A') RETURNING id", c=cls
        )
        far_section = await _one(
            conn, "INSERT INTO sections (class_id, name) VALUES (:c, 'A') RETURNING id", c=far_cls
        )

        async def child(branch: UUID, sec: UUID, no: str) -> str:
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
                {"s": student, "sec": sec},
            )
            return str(student)

        gate_id = await _user(conn, "teacher", b0)
        staff_id = await _one(
            conn,
            "INSERT INTO staff (user_id, branch_id, employee_no, name, shift_start, shift_end)"
            " VALUES (:u, :b, 'E-1', 'Gate Teacher', '00:00', '23:59') RETURNING id",
            u=gate_id,
            b=b0,
        )
        accountant_id = await _user(conn, "accountant")
        principal_far_id = await _user(conn, "principal", b1)
        return World(
            school=school,
            b0=str(b0),
            b1=str(b1),
            section=str(section),
            child_a=await child(b0, section, "A-1"),
            child_b=await child(b0, section, "A-2"),
            far_child=await child(b1, far_section, "B-1"),
            staff_id=str(staff_id),
            admin=school.headers(),
            gate=_h(school, gate_id),
            accountant=_h(school, accountant_id),
            principal_far=_h(school, principal_far_id),
            today=today,
        )


async def _issue(
    client: httpx.AsyncClient, w: World, person_type: str, person_id: str, **extra: Any
) -> dict[str, Any]:
    r = await client.post(
        f"{N}/cards",
        headers=w.admin,
        json={"person_type": person_type, "person_id": person_id, **extra},
    )
    assert r.status_code == 201, r.text
    return r.json()  # type: ignore[no-any-return]


async def _scan(
    client: httpx.AsyncClient,
    w: World,
    h: dict[str, str] | None = None,
    branch: str | None = None,
    direction: str = "entry",
    **credential: Any,
) -> httpx.Response:
    return await client.post(
        f"{N}/scan",
        headers=h or w.gate,
        json={"branch_id": branch or w.b0, "direction": direction, **credential},
    )


async def _rows(owner: AsyncEngine, school: School, sql: str, **params: Any) -> list[Any]:
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        return list((await conn.execute(text(sql), params)).all())


async def test_module_and_flag_gating(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, b = two_schools
    w = await _world(owner_engine, a, module_on=False)
    assert (await client.get(N, headers=w.admin)).status_code == 403  # module off
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await conn.execute(
            text(
                "INSERT INTO tenant_modules (tenant_id, module_key, enabled)"
                " VALUES (:t, 'idcards', true)"
            ),
            {"t": a.id},
        )
    r = await client.get(N, headers=w.admin)
    assert r.status_code == 403 and r.json()["detail"] == "feature not enabled"  # flag off
    await _world(owner_engine, b)  # module on, but the pilot flag names only a
    async with _flags_on(owner_engine, a, FLAG):
        assert (await client.get(N, headers=w.admin)).status_code == 200
        assert (await client.get(N, headers=b.headers())).status_code == 403


async def test_issue_scan_marks_present_and_duplicate_guard(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, FLAG):
        card = await _issue(client, w, "student", w.child_a)
        assert card["token"].startswith("fss1.") and card["manual_code"]
        # a second active card for the same child conflicts
        r = await client.post(
            f"{N}/cards",
            headers=w.admin,
            json={"person_type": "student", "person_id": w.child_a},
        )
        assert r.status_code == 409
        # list/print-data never re-show the token
        items = (await client.get(f"{N}/cards", headers=w.admin)).json()["items"]
        assert len(items) == 1 and "token" not in items[0]
        printed = (
            await client.post(
                f"{N}/cards/print-data", headers=w.admin, json={"card_ids": [card["id"]]}
            )
        ).json()["items"]
        assert printed[0]["person_no"] == "A-1" and "token" not in printed[0]

        r = await _scan(client, w, token=card["token"])
        assert r.status_code == 200, r.text
        assert r.json()["result"] == "marked_present"
        assert r.json()["attendance_status"] == "P"
        marks = await _rows(
            owner_engine,
            a,
            "SELECT status, source, section_id FROM student_attendance WHERE date = :d",
            d=w.today,
        )
        assert [(m.status, m.source, str(m.section_id)) for m in marks] == [("P", "qr", w.section)]
        # immediate repeat: duplicate, no second mark, still 200 for the gate
        r = await _scan(client, w, token=card["token"])
        assert r.json()["result"] == "duplicate"
        # exit logs only, status stays P
        r = await _scan(client, w, token=card["token"], direction="exit")
        assert r.json()["result"] == "exit_recorded" and r.json()["attendance_status"] == "P"
        logs = await _rows(
            owner_engine, a, "SELECT direction, result FROM qr_scan_log ORDER BY scanned_at, id"
        )
        assert [(log.direction, log.result) for log in logs] == [
            ("entry", "marked_present"),
            ("entry", "duplicate"),
            ("exit", "exit_recorded"),
        ]
        listed = (await client.get(f"{N}/scans", headers=w.admin)).json()
        assert listed["total"] == 3


async def test_tamper_revoke_regenerate_and_manual_code(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, FLAG):
        card = await _issue(client, w, "student", w.child_a)
        tampered = card["token"][:-2] + ("aa" if not card["token"].endswith("aa") else "bb")
        assert (await _scan(client, w, token=tampered)).status_code == 422
        assert (await _scan(client, w, manual_code="XXXX-XXXX-XX")).status_code == 422
        # manual code works (typed lowercase, no dashes)
        r = await _scan(client, w, manual_code=card["manual_code"].replace("-", "").lower())
        assert r.json()["result"] == "marked_present"
        # revoke: token and code both die, scan is logged as revoked
        r = await client.post(f"{N}/cards/{card['id']}/revoke", headers=w.admin)
        assert r.json()["status"] == "revoked"
        r = await _scan(client, w, token=card["token"], direction="exit")
        assert r.json()["result"] == "revoked"
        # regenerate: new token works, old token/code stay dead
        fresh = (await client.post(f"{N}/cards/{card['id']}/regenerate", headers=w.admin)).json()
        assert fresh["generation"] == 2 and fresh["token"] != card["token"]
        assert (await _scan(client, w, token=card["token"])).status_code == 422
        assert (await _scan(client, w, manual_code=card["manual_code"])).status_code == 422
        r = await _scan(client, w, token=fresh["token"], direction="exit")
        assert r.json()["result"] == "exit_recorded"
        # only hashes at rest
        stored = await _rows(owner_engine, a, "SELECT token_hash, manual_code_hash FROM id_cards")
        assert all(len(s.token_hash) == 64 and fresh["token"] not in s.token_hash for s in stored)
        # F1: the short code is keyed HMAC at rest, never unsalted sha256
        code = normalize_manual_code(fresh["manual_code"])
        assert stored[0].manual_code_hash == manual_code_hash(code)
        assert stored[0].manual_code_hash != hashlib.sha256(code.encode()).hexdigest()


async def test_expired_and_absent_correction_and_parent_alert(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with owner_engine.begin() as conn:  # parent login linked to child_a
        await set_context(conn, a.id, TEST_USER_ID)
        parent_id = await _user(conn, "parent")
        guardian = await _one(
            conn,
            "INSERT INTO guardians (family_id, user_id, first_name, relation)"
            " SELECT family_id, :u, 'Aslam', 'father' FROM students WHERE id = :s RETURNING id",
            u=parent_id,
            s=w.child_a,
        )
        await conn.execute(
            text("INSERT INTO student_guardians (student_id, guardian_id) VALUES (:s, :g)"),
            {"s": w.child_a, "g": guardian},
        )
        # teacher already marked the child absent today
        await conn.execute(
            text(
                "INSERT INTO student_attendance (enrollment_id, section_id, date, status,"
                " marked_by, marked_at) SELECT id, section_id, :d, 'A', :u, now()"
                " FROM enrollments WHERE student_id = :s"
            ),
            {"d": w.today, "u": a.user_id, "s": w.child_a},
        )
    async with _flags_on(owner_engine, a, FLAG, "attendance_alerts", "parent_portal"):
        card = await _issue(client, w, "student", w.child_a)
        r = await _scan(client, w, token=card["token"])
        assert r.json()["result"] == "marked_present"  # gate scan corrects the absent mark
        alerts = await _rows(owner_engine, a, "SELECT status, state FROM attendance_alerts")
        assert [(x.status, x.state) for x in alerts] == [("P", "pending")]
        # expired card: refused and logged, no attendance change
        old = await _issue(
            client,
            w,
            "student",
            w.child_b,
            expires_on=(w.today - timedelta(days=1)).isoformat(),
        )
        r = await _scan(client, w, token=old["token"])
        assert r.json()["result"] == "expired"
        marks = await _rows(
            owner_engine, a, "SELECT status FROM student_attendance WHERE date = :d", d=w.today
        )
        assert [m.status for m in marks] == ["P"]


async def test_staff_scan_entry_exit(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, FLAG):
        card = await _issue(client, w, "staff", w.staff_id)
        r = await _scan(client, w, token=card["token"])
        assert r.json()["result"] == "marked_present" and r.json()["person_type"] == "staff"
        r = await _scan(client, w, token=card["token"], direction="exit")
        assert r.json()["result"] == "exit_recorded"
        rows = await _rows(
            owner_engine,
            a,
            "SELECT status, source, check_in, check_out, late_minutes FROM staff_attendance"
            " WHERE date = :d",
            d=w.today,
        )
        assert len(rows) == 1
        assert rows[0].status == "P" and rows[0].source == "qr"
        assert rows[0].check_in is not None and rows[0].check_out is not None
        assert rows[0].late_minutes is not None


async def test_permissions_branch_scope_and_bulk(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, FLAG):
        # accountant: nothing; gate teacher: scan only — no card list/scan log
        assert (await client.get(f"{N}/cards", headers=w.accountant)).status_code == 403
        assert (await client.get(f"{N}/cards", headers=w.gate)).status_code == 403
        assert (await client.get(f"{N}/scans", headers=w.gate)).status_code == 403
        # pickers are scan-guarded and scan-scoped (F4): teacher sees branch 0,
        # far principal branch 1, admin both, accountant nothing
        pickers = (await client.get(f"{N}/pickers", headers=w.gate)).json()
        assert [b["id"] for b in pickers["branches"]] == [w.b0]
        pickers = (await client.get(f"{N}/pickers", headers=w.principal_far)).json()
        assert [b["id"] for b in pickers["branches"]] == [w.b1]
        pickers = (await client.get(f"{N}/pickers", headers=w.admin)).json()
        assert {b["id"] for b in pickers["branches"]} == {w.b0, w.b1}
        assert (await client.get(f"{N}/pickers", headers=w.accountant)).status_code == 403
        r = await client.post(
            f"{N}/cards",
            headers=w.gate,
            json={"person_type": "student", "person_id": w.child_a},
        )
        assert r.status_code == 403
        # branch-1 principal cannot issue for a branch-0 child (404, not 403)
        r = await client.post(
            f"{N}/cards",
            headers=w.principal_far,
            json={"person_type": "student", "person_id": w.child_a},
        )
        assert r.status_code == 404
        # bulk issue the section, then again: second run skips everyone
        r = await client.post(
            f"{N}/cards/bulk",
            headers=w.admin,
            json={"person_type": "student", "section_id": w.section},
        )
        assert r.status_code == 200, r.text
        assert len(r.json()["issued"]) == 2 and r.json()["skipped"] == 0
        token_a = next(i["token"] for i in r.json()["issued"] if i["person_no"] == "A-1")
        r = await client.post(
            f"{N}/cards/bulk",
            headers=w.admin,
            json={"person_type": "student", "section_id": w.section},
        )
        assert r.json() == {"issued": [], "skipped": 2}
        # gate teacher (branch 0) scanning at branch 1: branch not theirs
        r = await _scan(client, w, branch=w.b1, token=token_a)
        assert r.status_code == 404
        # admin scanning a branch-0 card at branch 1: mismatch, logged
        r = await _scan(client, w, h=w.admin, branch=w.b1, token=token_a)
        assert r.json()["result"] == "branch_mismatch"
        # far-branch principal sees no branch-0 cards or scans
        items = (await client.get(f"{N}/cards", headers=w.principal_far)).json()
        assert items["total"] == 0
        # the branch_mismatch scan happened at branch 1, so branch 1 sees that one log
        scans = (await client.get(f"{N}/scans", headers=w.principal_far)).json()
        assert scans["total"] == 1 and scans["items"][0]["result"] == "branch_mismatch"


async def test_cross_tenant_card_is_invalid_and_invisible(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, b = two_schools
    wa = await _world(owner_engine, a)
    wb = await _world(owner_engine, b)
    async with _flags_on(owner_engine, a, FLAG):
        card = await _issue(client, wa, "student", wa.child_a)
    async with _flags_on(owner_engine, b, FLAG):
        # school B's gate cannot use or see school A's card
        r = await _scan(client, wb, h=wb.admin, branch=wb.b0, token=card["token"])
        assert r.status_code == 422
        r = await _scan(client, wb, h=wb.admin, branch=wb.b0, manual_code=card["manual_code"])
        assert r.status_code == 422
        items = (await client.get(f"{N}/cards", headers=wb.admin)).json()
        assert items["total"] == 0
        r = await client.post(f"{N}/cards/{card['id']}/revoke", headers=wb.admin)
        assert r.status_code == 404


async def test_audit_log_redacts_card_hashes(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    """F1: audit rows for id_cards carry neither credential hash."""
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, FLAG):
        card = await _issue(client, w, "student", w.child_a)
        fresh = (await client.post(f"{N}/cards/{card['id']}/regenerate", headers=w.admin)).json()
        stored = await _rows(owner_engine, a, "SELECT token_hash, manual_code_hash FROM id_cards")
        audit = await _rows(
            owner_engine,
            a,
            "SELECT coalesce(before::text, '') || coalesce(after::text, '') AS body"
            " FROM audit_log WHERE table_name = 'id_cards'",
        )
        assert audit, "issue/regenerate are audited"
        for row in audit:
            assert stored[0].token_hash not in row.body
            assert stored[0].manual_code_hash not in row.body
            assert "token_hash" not in row.body and "manual_code_hash" not in row.body
        # and the manual code still scans after the HMAC change
        r = await _scan(client, w, manual_code=fresh["manual_code"])
        assert r.json()["result"] == "marked_present"


async def test_scan_failure_rate_limit(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    """F2: 20 failed scans / 5 min per tenant+login -> 429 + Retry-After;
    successes are uncounted, so normal gate volume is unaffected."""
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, FLAG):
        card = await _issue(client, w, "student", w.child_a)
        # 25 successful scans (present + duplicates) never trip the limiter
        for _ in range(25):
            r = await _scan(client, w, token=card["token"])
            assert r.status_code == 200, r.text
        # one refused known-card scan counts as a failure
        other = await _issue(client, w, "student", w.child_b)
        await client.post(f"{N}/cards/{other['id']}/revoke", headers=w.admin)
        r = await _scan(client, w, token=other["token"], direction="exit")
        assert r.json()["result"] == "revoked"
        # 19 invalid codes bring the gate login to 20 failures, all plain 422
        for _ in range(19):
            r = await _scan(client, w, manual_code="XXXX-XXXX-XX")
            assert r.status_code == 422, r.text
        # the next scan is braked, invalid or valid, with Retry-After
        r = await _scan(client, w, manual_code="XXXX-XXXX-XX")
        assert r.status_code == 429 and int(r.headers["Retry-After"]) > 0
        r = await _scan(client, w, token=card["token"], direction="exit")
        assert r.status_code == 429
        # a different login in the same school is unaffected
        r = await _scan(client, w, h=w.admin, manual_code="XXXX-XXXX-XX")
        assert r.status_code == 422


async def test_branch_transfer_regenerate_and_staff_scan(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    """F3: regenerate needs manage scope on the person's current branch;
    a transferred staff member's scan is branch_mismatch with no write."""
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, FLAG):
        # far child (branch 1) transfers to branch 0: the branch-1 principal
        # holds manage on the card's old branch only, so regenerate is 404
        card = await _issue(client, w, "student", w.far_child)
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            await conn.execute(
                text("UPDATE students SET branch_id = :b WHERE id = :s"),
                {"b": w.b0, "s": w.far_child},
            )
        r = await client.post(f"{N}/cards/{card['id']}/regenerate", headers=w.principal_far)
        assert r.status_code == 404, r.text
        fresh = (await client.post(f"{N}/cards/{card['id']}/regenerate", headers=w.admin)).json()
        assert fresh["branch_id"] == w.b0 and fresh["token"] != card["token"]

        # staff transfers to branch 1: entry and exit scans at branch 0 are
        # refused and write no attendance / check-out
        staff_card = await _issue(client, w, "staff", w.staff_id)
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            await conn.execute(
                text("UPDATE staff SET branch_id = :b WHERE id = :s"),
                {"b": w.b1, "s": w.staff_id},
            )
        for direction in ("entry", "exit"):
            r = await _scan(client, w, token=staff_card["token"], direction=direction)
            assert r.json()["result"] == "branch_mismatch", r.text
        rows = await _rows(owner_engine, a, "SELECT status FROM staff_attendance")
        assert rows == []

        # back at branch 0 with an absent mark: entry corrects to present
        # and leaves no stale check-out behind the new check-in
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            await conn.execute(
                text("UPDATE staff SET branch_id = :b WHERE id = :s"),
                {"b": w.b0, "s": w.staff_id},
            )
            await conn.execute(
                text(
                    "INSERT INTO staff_attendance (staff_id, branch_id, date, status,"
                    " marked_by, marked_at) VALUES (:s, :b, :d, 'A', :u, now())"
                ),
                {"s": w.staff_id, "b": w.b0, "d": w.today, "u": a.user_id},
            )
        r = await _scan(client, w, token=staff_card["token"])
        assert r.json()["result"] == "marked_present", r.text
        rows = await _rows(
            owner_engine, a, "SELECT status, check_in, check_out FROM staff_attendance"
        )
        assert [(x.status, x.check_in is not None, x.check_out) for x in rows] == [
            ("P", True, None)
        ]


async def test_qa_edges_already_present_exit_first_revoke_idempotent_inactive(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    """QA edges: a teacher's present mark is kept (already_present, source
    untouched), an exit scan before any entry creates no staff row, revoke
    is idempotent, and a card whose person went inactive is refused."""
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with owner_engine.begin() as conn:  # teacher already marked child_a present
        await set_context(conn, a.id, TEST_USER_ID)
        await conn.execute(
            text(
                "INSERT INTO student_attendance (enrollment_id, section_id, date, status,"
                " marked_by, marked_at) SELECT id, section_id, :d, 'P', :u, now()"
                " FROM enrollments WHERE student_id = :s"
            ),
            {"d": w.today, "u": a.user_id, "s": w.child_a},
        )
    async with _flags_on(owner_engine, a, FLAG):
        card = await _issue(client, w, "student", w.child_a)
        r = await _scan(client, w, token=card["token"])
        assert r.json()["result"] == "already_present", r.text
        marks = await _rows(
            owner_engine,
            a,
            "SELECT status, source FROM student_attendance WHERE date = :d",
            d=w.today,
        )
        assert [(m.status, m.source) for m in marks] == [("P", "manual")]

        # exit before any entry: logged, but no staff attendance row appears
        staff_card = await _issue(client, w, "staff", w.staff_id)
        r = await _scan(client, w, token=staff_card["token"], direction="exit")
        assert r.json()["result"] == "exit_recorded", r.text
        assert await _rows(owner_engine, a, "SELECT status FROM staff_attendance") == []

        # revoke twice: second call is a plain idempotent 200, same stamp
        first = (await client.post(f"{N}/cards/{staff_card['id']}/revoke", headers=w.admin)).json()
        second = (await client.post(f"{N}/cards/{staff_card['id']}/revoke", headers=w.admin)).json()
        assert first["status"] == second["status"] == "revoked"
        assert first["revoked_at"] == second["revoked_at"]

        # person went inactive after issue: scan refused, no attendance write
        other = await _issue(client, w, "student", w.child_b)
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            await conn.execute(
                text("UPDATE students SET status = 'inactive' WHERE id = :s"), {"s": w.child_b}
            )
        r = await _scan(client, w, token=other["token"])
        assert r.json()["result"] == "inactive_person", r.text
        marks = await _rows(
            owner_engine, a, "SELECT status FROM student_attendance WHERE date = :d", d=w.today
        )
        assert [m.status for m in marks] == ["P"]  # only child_a's manual mark
