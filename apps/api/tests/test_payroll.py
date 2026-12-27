"""Phase 2 salaries & expenses: structures, payslips, payments, approval, P&L.

Money is bigint paisa, insert/reverse only. Generating a month is idempotent;
a changed structure replaces only an unpaid slip. Expenses count in the P&L
only once approved by a payroll.approve holder.
"""

from dataclasses import dataclass
from typing import Any, cast
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.rbac import grant_role
from tests.conftest import TEST_USER_ID, School, set_context
from tests.test_attendance_api import _flags_on, _h, _one, _user

pytestmark = pytest.mark.anyio

N = "/api/v1/payroll"
PERIOD = "2026-12"


@dataclass
class World:
    school: School
    sara: str  # staff branch 0, linked teacher login
    sara_h: dict[str, str]
    omar: str  # staff branch 0, no login
    far: str  # staff branch 1
    inactive: str  # staff branch 0, inactive
    accountant: dict[str, str]  # payroll view+manage, no approve/reverse
    principal_far: dict[str, str]  # all permissions, branch 1 only
    nobody: dict[str, str]  # student role: no payroll permission, no staff link


async def _world(owner: AsyncEngine, school: School) -> World:
    b0, b1 = school.branch_ids
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        await conn.execute(
            text(
                "INSERT INTO tenant_modules (tenant_id, module_key, enabled)"
                " VALUES (:t, 'payroll', true) ON CONFLICT DO NOTHING"
            ),
            {"t": school.id},
        )
        sara_uid = await _user(conn, "teacher")
        sara = await _one(
            conn,
            "INSERT INTO staff (user_id, branch_id, employee_no, name)"
            " VALUES (:u, :b, 'E-SARA', 'Sara') RETURNING id",
            u=sara_uid,
            b=b0,
        )
        omar = await _one(
            conn,
            "INSERT INTO staff (branch_id, employee_no, name)"
            " VALUES (:b, 'E-OMAR', 'Omar') RETURNING id",
            b=b0,
        )
        far = await _one(
            conn,
            "INSERT INTO staff (branch_id, employee_no, name)"
            " VALUES (:b, 'E-FAR', 'Farah') RETURNING id",
            b=b1,
        )
        inactive = await _one(
            conn,
            "INSERT INTO staff (branch_id, employee_no, name, status)"
            " VALUES (:b, 'E-OLD', 'Old Timer', 'inactive') RETURNING id",
            b=b0,
        )
        return World(
            school=school,
            sara=str(sara),
            sara_h=_h(school, sara_uid),
            omar=str(omar),
            far=str(far),
            inactive=str(inactive),
            accountant=_h(school, await _user(conn, "accountant")),
            principal_far=_h(school, await _user(conn, "principal", b1)),
            nobody=_h(school, await _user(conn, "student")),
        )


async def _structure(
    client: httpx.AsyncClient, h: dict[str, str], staff_id: str, **over: Any
) -> httpx.Response:
    body = {
        "staff_id": staff_id,
        "effective_month": "2026-11",
        "basic_minor": 5_000_000,  # Rs 50,000
        "allowances_minor": 500_000,
        "deductions_minor": 100_000,
        **over,
    }
    return await client.post(f"{N}/structures", headers=h, json=body)


async def _generate(client: httpx.AsyncClient, h: dict[str, str], **over: Any) -> httpx.Response:
    return await client.post(f"{N}/payslips/generate", headers=h, json={"period": PERIOD, **over})


def _slip(result: dict[str, Any], staff_id: str) -> dict[str, Any]:
    return cast("dict[str, Any]", next(s for s in result["payslips"] if s["staff_id"] == staff_id))


async def test_flag_and_module_gating(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, b = two_schools
    await _world(owner_engine, a)
    # module on, flag off (migration default): everything 403
    assert (await client.get(N, headers=_h(a))).status_code == 403
    assert (await client.get(f"{N}/payslips", headers=_h(a))).status_code == 403
    assert (await client.get(N, headers={"Host": a.host})).status_code == 401
    async with _flags_on(owner_engine, a, "salaries_expenses"):
        assert (await client.get(N, headers=_h(a))).json() == {"module": "payroll"}
        # the other school is not piloted and has no module row: still 403
        assert (await client.get(N, headers=_h(b))).status_code == 403
        # module off beats flag on
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            await conn.execute(
                text("UPDATE tenant_modules SET enabled = false WHERE module_key = 'payroll'")
            )
        assert (await client.get(N, headers=_h(a))).status_code == 403


async def test_structures_generate_and_regenerate(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, "salaries_expenses"):
        # validation: deductions over basic+allowances, float paisa, negative
        r = await _structure(client, _h(a), w.sara, deductions_minor=9_000_000)
        assert r.status_code == 422, r.text
        r = await _structure(client, _h(a), w.sara, basic_minor=100.5)
        assert r.status_code == 422, r.text
        r = await _structure(client, _h(a), w.sara, basic_minor=-1)
        assert r.status_code == 422, r.text
        # teacher/nobody cannot write or read office payroll
        assert (await _structure(client, w.sara_h, w.sara)).status_code == 403
        assert (await client.get(f"{N}/structures", headers=w.nobody)).status_code == 403
        # branch-scoped principal cannot structure branch 0 staff (404, not 403)
        assert (await _structure(client, w.principal_far, w.sara)).status_code == 404

        assert (await _structure(client, w.accountant, w.sara)).status_code == 201
        assert (await _structure(client, _h(a), w.omar)).status_code == 201
        assert (await _structure(client, _h(a), w.far)).status_code == 201
        assert (await _structure(client, _h(a), w.inactive)).status_code == 201

        r = await _generate(client, w.accountant)
        assert r.status_code == 200, r.text
        result = r.json()
        # Sara + Omar + Farah; the inactive member gets no slip
        assert (result["created"], result["regenerated"], result["unchanged"]) == (3, 0, 0)
        sara_slip = _slip(result, w.sara)
        assert sara_slip["net_minor"] == 5_400_000
        assert sara_slip["status"] == "unpaid" and sara_slip["balance_minor"] == 5_400_000

        # idempotent re-run
        result = (await _generate(client, _h(a))).json()
        assert (result["created"], result["regenerated"], result["unchanged"]) == (0, 0, 3)
        assert _slip(result, w.sara)["id"] == sara_slip["id"]

        # a newer structure version regenerates the still-unpaid slip
        r = await _structure(client, _h(a), w.sara, effective_month=PERIOD, basic_minor=6_000_000)
        assert r.status_code == 201, r.text
        assert r.json()["net_minor"] == 6_400_000
        result = (await _generate(client, _h(a))).json()
        assert (result["created"], result["regenerated"], result["unchanged"]) == (0, 1, 2)
        new_slip = _slip(result, w.sara)
        assert new_slip["id"] != sara_slip["id"] and new_slip["net_minor"] == 6_400_000
        # the voided slip stays readable as history for the office
        old = await client.get(f"{N}/payslips/{sara_slip['id']}", headers=_h(a))
        assert old.json()["status"] == "void" and old.json()["balance_minor"] == 0
        # structure history keeps both versions, newest first
        rows = (
            await client.get(f"{N}/structures", headers=_h(a), params={"staff_id": w.sara})
        ).json()
        assert [x["effective_month"] for x in rows] == [PERIOD, "2026-11"]

        # once money moves, the slip is immutable: a raise is skipped, not applied
        pay = await client.post(
            f"{N}/payslips/{new_slip['id']}/payments",
            headers=w.accountant,
            json={"amount_minor": 1_000_000, "method": "cash", "paid_on": "2026-12-28"},
        )
        assert pay.status_code == 201, pay.text
        await _structure(client, _h(a), w.sara, effective_month=PERIOD, basic_minor=7_000_000)
        result = (await _generate(client, _h(a))).json()
        assert result["skipped_paid"] == 1 and result["regenerated"] == 0
        kept = _slip(result, w.sara)
        assert kept["id"] == new_slip["id"] and kept["net_minor"] == 6_400_000
        assert kept["status"] == "partial" and kept["balance_minor"] == 5_400_000

        # branch filter + branch scope on reads
        result = (await _generate(client, w.principal_far)).json()
        assert [s["staff_id"] for s in result["payslips"]] == [w.far]
        slips = (await client.get(f"{N}/payslips", headers=w.principal_far)).json()
        assert [s["staff_id"] for s in slips] == [w.far]
        r = await client.get(f"{N}/payslips/{new_slip['id']}", headers=w.principal_far)
        assert r.status_code == 404


async def test_salary_payments_partial_overpay_reverse(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, "salaries_expenses"):
        await _structure(client, _h(a), w.sara)
        slip = _slip((await _generate(client, _h(a))).json(), w.sara)
        url = f"{N}/payslips/{slip['id']}/payments"
        # overpay and bank-without-reference are refused, nothing written
        r = await client.post(
            url,
            headers=_h(a),
            json={"amount_minor": 5_400_001, "method": "cash", "paid_on": "2026-12-28"},
        )
        assert r.status_code == 409, r.text
        r = await client.post(
            url,
            headers=_h(a),
            json={"amount_minor": 100, "method": "bank", "paid_on": "2026-12-28"},
        )
        assert r.status_code == 422, r.text
        # partial payment, idempotent retry with the same key
        key = str(uuid4())
        body = {
            "amount_minor": 2_000_000,
            "method": "bank",
            "paid_on": "2026-12-28",
            "reference": "TRX-1",
            "idempotency_key": key,
        }
        r = await client.post(url, headers=w.accountant, json=body)
        assert r.status_code == 201, r.text
        assert r.json()["paid_minor"] == 2_000_000 and r.json()["status"] == "partial"
        r = await client.post(url, headers=w.accountant, json=body)
        assert r.status_code == 201 and len(r.json()["payments"]) == 1
        payment_id = r.json()["payments"][0]["id"]

        # the accountant who paid cannot reverse; principal/admin can
        r = await client.post(
            f"{N}/payments/{payment_id}/reverse",
            headers=w.accountant,
            json={"reason": "wrong account"},
        )
        assert r.status_code == 403
        r = await client.post(
            f"{N}/payments/{payment_id}/reverse",
            headers=_h(a),
            json={"reason": "wrong account", "paid_on": "2026-12-29"},
        )
        assert r.status_code == 200, r.text
        assert r.json()["paid_minor"] == 0 and r.json()["status"] == "unpaid"
        assert [p["amount_minor"] for p in r.json()["payments"]] == [2_000_000, -2_000_000]
        reversal_id = r.json()["payments"][1]["id"]
        # double reverse and reversing a reversal both conflict
        for pid in (payment_id, reversal_id):
            r = await client.post(
                f"{N}/payments/{pid}/reverse", headers=_h(a), json={"reason": "again"}
            )
            assert r.status_code == 409, r.text

        # pay in full: balance closes, further payment conflicts
        r = await client.post(
            url,
            headers=_h(a),
            json={"amount_minor": 5_400_000, "method": "cash", "paid_on": "2026-12-30"},
        )
        assert r.json()["status"] == "paid" and r.json()["balance_minor"] == 0
        r = await client.post(
            url,
            headers=_h(a),
            json={"amount_minor": 1, "method": "cash", "paid_on": "2026-12-30"},
        )
        assert r.status_code == 409


async def test_my_payslips_own_only(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, "salaries_expenses"):
        await _structure(client, _h(a), w.sara)
        await _structure(client, _h(a), w.omar)
        result = (await _generate(client, _h(a))).json()
        mine = (await client.get(f"{N}/my-payslips", headers=w.sara_h)).json()
        assert [s["staff_id"] for s in mine] == [w.sara]
        omar_slip = _slip(result, w.omar)
        r = await client.get(f"{N}/my-payslips/{omar_slip['id']}", headers=w.sara_h)
        assert r.status_code == 404  # a colleague's slip is simply not found
        r = await client.get(f"{N}/my-payslips/{mine[0]['id']}", headers=w.sara_h)
        assert r.status_code == 200 and r.json()["payments"] == []
        # no staff link: no own view at all; office list needs payroll.view
        assert (await client.get(f"{N}/my-payslips", headers=w.nobody)).status_code == 403
        assert (await client.get(f"{N}/payslips", headers=w.sara_h)).status_code == 403


async def test_expenses_approval_workflow(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    b0, b1 = a.branch_ids
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, "salaries_expenses"):
        # school-wide category needs an all-branches manager; branch one is scoped
        r = await client.post(
            f"{N}/expense-categories", headers=w.principal_far, json={"name": "Utilities"}
        )
        assert r.status_code == 403
        r = await client.post(
            f"{N}/expense-categories", headers=w.accountant, json={"name": "Utilities"}
        )
        assert r.status_code == 201, r.text
        utilities = r.json()["id"]
        r = await client.post(f"{N}/expense-categories", headers=_h(a), json={"name": "utilities"})
        assert r.status_code == 409  # same name, any case
        r = await client.post(
            f"{N}/expense-categories",
            headers=w.principal_far,
            json={"name": "Far branch only", "branch_id": str(b1)},
        )
        assert r.status_code == 201, r.text
        far_cat = r.json()["id"]

        async def expense(headers: dict[str, str], **over: Any) -> httpx.Response:
            body = {
                "branch_id": str(b0),
                "category_id": utilities,
                "amount_minor": 250_000,
                "expense_date": "2026-12-10",
                "note": "Electricity bill",
                **over,
            }
            return await client.post(f"{N}/expenses", headers=headers, json=body)

        # another branch's category and an out-of-scope branch are refused
        assert (await expense(_h(a), category_id=far_cat)).status_code == 422
        assert (await expense(w.principal_far)).status_code == 404
        r = await expense(w.accountant)
        assert r.status_code == 201, r.text
        bill = r.json()
        assert bill["status"] == "pending"

        # the accountant enters but cannot approve; admin approves
        r = await client.post(f"{N}/expenses/{bill['id']}/approve", headers=w.accountant, json={})
        assert r.status_code == 403
        r = await client.post(f"{N}/expenses/{bill['id']}/approve", headers=_h(a), json={})
        assert r.status_code == 200 and r.json()["status"] == "approved"
        # decided is decided
        r = await client.post(f"{N}/expenses/{bill['id']}/approve", headers=_h(a), json={})
        assert r.status_code == 409
        # cancelling approved money needs payroll.reverse (accountant lacks it)
        r = await client.post(
            f"{N}/expenses/{bill['id']}/cancel",
            headers=w.accountant,
            json={"reason": "duplicate bill"},
        )
        assert r.status_code == 403
        r = await client.post(
            f"{N}/expenses/{bill['id']}/cancel",
            headers=_h(a),
            json={"reason": "duplicate bill"},
        )
        assert r.status_code == 200 and r.json()["status"] == "cancelled"

        # reject needs a reason and is terminal
        second = (await expense(w.accountant, amount_minor=100_000)).json()
        r = await client.post(f"{N}/expenses/{second['id']}/reject", headers=_h(a), json={})
        assert r.status_code == 422
        r = await client.post(
            f"{N}/expenses/{second['id']}/reject",
            headers=_h(a),
            json={"reason": "no receipt"},
        )
        assert r.json()["status"] == "rejected"
        r = await client.post(
            f"{N}/expenses/{second['id']}/cancel", headers=_h(a), json={"reason": "x"}
        )
        assert r.status_code == 409

        # pending cancel by the entering accountant is fine
        third = (await expense(w.accountant, amount_minor=50_000)).json()
        r = await client.post(
            f"{N}/expenses/{third['id']}/cancel",
            headers=w.accountant,
            json={"reason": "entered twice"},
        )
        assert r.json()["status"] == "cancelled"

        rows = (await client.get(f"{N}/expenses", headers=_h(a), params={"period": PERIOD})).json()
        assert {x["status"] for x in rows} == {"cancelled", "rejected"}
        rows = (await client.get(f"{N}/expenses", headers=w.principal_far)).json()
        assert rows == []  # branch 0 expenses are outside the far principal's scope


async def test_summary_pnl_math_and_income_gating(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    b0 = a.branch_ids[0]
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, "salaries_expenses"):
        await _structure(client, _h(a), w.sara)  # net 5,400,000
        slip = _slip((await _generate(client, _h(a))).json(), w.sara)
        await client.post(
            f"{N}/payslips/{slip['id']}/payments",
            headers=_h(a),
            json={"amount_minor": 4_000_000, "method": "cash", "paid_on": "2026-12-28"},
        )
        cat = (
            await client.post(f"{N}/expense-categories", headers=_h(a), json={"name": "Utilities"})
        ).json()["id"]
        for amount, approve in ((250_000, True), (100_000, False)):
            e = (
                await client.post(
                    f"{N}/expenses",
                    headers=w.accountant,
                    json={
                        "branch_id": str(b0),
                        "category_id": cat,
                        "amount_minor": amount,
                        "expense_date": "2026-12-10",
                    },
                )
            ).json()
            if approve:
                await client.post(f"{N}/expenses/{e['id']}/approve", headers=_h(a), json={})

        # fees module off: income is null, never a leaked total
        r = await client.get(f"{N}/summary", headers=_h(a), params={"period": PERIOD})
        assert r.status_code == 200, r.text
        s = r.json()
        assert s["income_minor"] is None and s["net_minor"] is None
        assert s["expenses_approved_minor"] == 250_000  # pending does not count
        assert s["expenses_pending_minor"] == 100_000 and s["expenses_pending_count"] == 1
        assert s["salaries_due_minor"] == 5_400_000
        assert s["salaries_paid_minor"] == 4_000_000
        assert s["salaries_balance_minor"] == 1_400_000
        assert s["expenses_by_category"] == [
            {"category_id": cat, "category_name": "Utilities", "approved_minor": 250_000}
        ]

        # seed one fee collection of Rs 20,000 received in December, fees on
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            await conn.execute(
                text("UPDATE tenant_modules SET enabled = true WHERE module_key = 'fees'")
            )
            family = await _one(
                conn, "INSERT INTO families (family_no) VALUES ('F-1') RETURNING id"
            )
            student = await _one(
                conn,
                "INSERT INTO students (branch_id, admission_no, family_id, first_name)"
                " VALUES (:b, 'A-1', :f, 'Ali') RETURNING id",
                b=b0,
                f=family,
            )
            cls = await _one(
                conn,
                "INSERT INTO classes (branch_id, name) VALUES (:b, 'Grade 1') RETURNING id",
                b=b0,
            )
            section = await _one(
                conn,
                "INSERT INTO sections (class_id, name) VALUES (:c, 'A') RETURNING id",
                c=cls,
            )
            head = await _one(conn, "INSERT INTO fee_heads (name) VALUES ('Tuition') RETURNING id")
            session = await _one(conn, "SELECT id FROM academic_sessions WHERE is_current")
            challan = await _one(
                conn,
                "INSERT INTO fee_challans (challan_no, student_id, session_id, section_id,"
                " period, issue_date, due_date, total_minor)"
                " VALUES ('CH-1', :st, :ses, :sec, '2026-12', '2026-12-01', '2026-12-10',"
                " 2000000) RETURNING id",
                st=student,
                ses=session,
                sec=section,
            )
            await conn.execute(
                text(
                    "INSERT INTO fee_challan_items (challan_id, fee_head_id, description,"
                    " amount_minor) VALUES (:ch, :h, 'Tuition', 2000000)"
                ),
                {"ch": challan, "h": head},
            )
            payment = await _one(
                conn,
                "INSERT INTO payments (receipt_no, student_id, method, amount_minor,"
                " received_at, received_by, idempotency_key)"
                " VALUES ('R-1', :st, 'cash', 2000000, '2026-12-15T12:00:00+00:00',"
                " :by, :k) RETURNING id",
                st=student,
                by=a.user_id,
                k=uuid4(),
            )
            await conn.execute(
                text(
                    "INSERT INTO payment_allocations (payment_id, challan_id, amount_minor)"
                    " VALUES (:p, :ch, 2000000)"
                ),
                {"p": payment, "ch": challan},
            )
        s = (
            await client.get(f"{N}/summary", headers=w.accountant, params={"period": PERIOD})
        ).json()
        assert s["income_minor"] == 2_000_000
        assert s["net_minor"] == 2_000_000 - 250_000 - 4_000_000


async def test_cross_tenant_isolation(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, b = two_schools
    w = await _world(owner_engine, a)
    await _world(owner_engine, b)  # B also has the module; pilot both schools
    async with _flags_on(owner_engine, a, "salaries_expenses"):
        async with owner_engine.begin() as conn:
            await set_context(conn, b.id, TEST_USER_ID)
            await conn.execute(
                text(
                    "INSERT INTO feature_flag_tenants (tenant_id, flag_key)"
                    " VALUES (:t, 'salaries_expenses')"
                ),
                {"t": b.id},
            )
        await _structure(client, _h(a), w.sara)
        slip = _slip((await _generate(client, _h(a))).json(), w.sara)
        assert (await client.get(f"{N}/payslips", headers=_h(b))).json() == []
        assert (await client.get(f"{N}/structures", headers=_h(b))).json() == []
        r = await client.get(f"{N}/payslips/{slip['id']}", headers=_h(b))
        assert r.status_code == 404
        r = await client.post(
            f"{N}/payslips/{slip['id']}/payments",
            headers=_h(b),
            json={"amount_minor": 1, "method": "cash", "paid_on": "2026-12-28"},
        )
        assert r.status_code == 404
        r = await _structure(client, _h(b), w.sara)
        assert r.status_code == 404  # A's staff id does not exist in B


async def test_db_money_guards(
    client: httpx.AsyncClient,
    app_engine: AsyncEngine,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
) -> None:
    """The app role itself cannot edit/delete money rows or overpay a slip."""
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, "salaries_expenses"):
        await _structure(client, _h(a), w.sara)
        slip = _slip((await _generate(client, _h(a))).json(), w.sara)
        await client.post(
            f"{N}/payslips/{slip['id']}/payments",
            headers=_h(a),
            json={"amount_minor": 1_000_000, "method": "cash", "paid_on": "2026-12-28"},
        )
        for sql in (
            "UPDATE salary_payments SET amount_minor = 1",
            "DELETE FROM salary_payments",
            "UPDATE payslips SET net_minor = 1",
            "DELETE FROM payslips",
            "UPDATE salary_structures SET basic_minor = 1",
            "DELETE FROM salary_structures",
            "DELETE FROM expenses",
            "UPDATE expenses SET amount_minor = 1",
        ):
            with pytest.raises(DBAPIError, match="permission denied"):
                async with app_engine.begin() as conn:
                    await set_context(conn, a.id, TEST_USER_ID)
                    await conn.execute(text(sql))
        # overpay straight at the database: the trigger refuses
        with pytest.raises(DBAPIError, match="exceeds the payslip balance"):
            async with app_engine.begin() as conn:
                await set_context(conn, a.id, TEST_USER_ID)
                await conn.execute(
                    text(
                        "INSERT INTO salary_payments (payslip_id, method, amount_minor, paid_on)"
                        " VALUES (:p, 'cash', 999999999, '2026-12-28')"
                    ),
                    {"p": slip["id"]},
                )
        # voiding a slip with payments is refused by trigger too
        with pytest.raises(DBAPIError, match="cannot be voided"):
            async with app_engine.begin() as conn:
                await set_context(conn, a.id, TEST_USER_ID)
                await conn.execute(
                    text(
                        "UPDATE payslips SET voided_at = now(), voided_by = :u,"
                        " void_reason = 'sneaky'"
                    ),
                    {"u": a.user_id},
                )


async def _custom_role(conn: Any, key: str, permissions: tuple[str, ...]) -> None:
    role = await _one(conn, "INSERT INTO roles (key, name) VALUES (:k, :k) RETURNING id", k=key)
    for perm in permissions:
        await conn.execute(
            text("INSERT INTO role_permissions (role_id, permission_key) VALUES (:r, :p)"),
            {"r": role, "p": perm},
        )


async def test_security_review_pickers_and_write_guards(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    """Security review: payroll-scoped pickers (no staff.view seeding), fake
    branch ids 404 not 500, idempotency-key payload match, period cap,
    reverse-only cancel, generate needs view+manage in the same branches."""
    a, _ = two_schools
    b0, b1 = a.branch_ids
    w = await _world(owner_engine, a)
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await _custom_role(conn, "pay_reverse_only", ("payroll.reverse",))
        await _custom_role(conn, "pay_manage_only", ("payroll.manage",))
        await _custom_role(conn, "pay_view_only", ("payroll.view",))
        reverser = _h(a, await _user(conn, "pay_reverse_only"))
        reverser_far = _h(a, await _user(conn, "pay_reverse_only", b1))
        manage_only = _h(a, await _user(conn, "pay_manage_only"))
        mixed_uid = await _user(conn, "pay_view_only", b0)
        await grant_role(conn, mixed_uid, "pay_manage_only")  # manage everywhere, view b0
        mixed = _h(a, mixed_uid)
    async with _flags_on(owner_engine, a, "salaries_expenses"):
        # accountant (no staff.view/branches.view) gets working pickers:
        # active staff only, no contact fields at all
        r = await client.get(f"{N}/pickers", headers=w.accountant)
        assert r.status_code == 200, r.text
        pickers = r.json()
        assert {s["name"] for s in pickers["staff"]} == {"Sara", "Omar", "Farah"}
        assert set(pickers["staff"][0]) == {"id", "name", "employee_no", "branch_id"}
        assert len(pickers["branches"]) == 2 and pickers["school_wide"] is True
        # branch-scoped manager sees only that branch's people; teacher neither
        pickers = (await client.get(f"{N}/pickers", headers=w.principal_far)).json()
        assert [s["name"] for s in pickers["staff"]] == ["Farah"]
        assert [b["id"] for b in pickers["branches"]] == [str(b1)]
        assert pickers["school_wide"] is False
        assert (await client.get(f"{N}/pickers", headers=w.sara_h)).status_code == 403

        # invented branch ids are 404, never a foreign-key 500
        fake = str(uuid4())
        r = await client.post(
            f"{N}/expense-categories", headers=_h(a), json={"name": "X", "branch_id": fake}
        )
        assert r.status_code == 404, r.text
        cat = (
            await client.post(f"{N}/expense-categories", headers=_h(a), json={"name": "Utilities"})
        ).json()["id"]
        r = await client.post(
            f"{N}/expenses",
            headers=_h(a),
            json={
                "branch_id": fake,
                "category_id": cat,
                "amount_minor": 100,
                "expense_date": "2026-12-10",
            },
        )
        assert r.status_code == 404, r.text

        # absurd periods are refused, not a 500 in month_bounds
        r = await client.get(f"{N}/summary", headers=_h(a), params={"period": "9999-12"})
        assert r.status_code == 422, r.text
        r = await client.post(f"{N}/payslips/generate", headers=_h(a), json={"period": "9999-12"})
        assert r.status_code == 422, r.text

        # generate: manage-only cannot read every salary through the answer;
        # view-b0 + manage-everywhere generates/returns branch 0 only
        await _structure(client, _h(a), w.sara)
        await _structure(client, _h(a), w.far)
        assert (await _generate(client, manage_only)).status_code == 403
        result = (await _generate(client, mixed)).json()
        assert [s["staff_id"] for s in result["payslips"]] == [w.sara]
        assert result["created"] == 1

        # idempotency key reused with different money conflicts, writes nothing
        slip = result["payslips"][0]
        key = str(uuid4())
        body = {
            "amount_minor": 1_000_000,
            "method": "cash",
            "paid_on": "2026-12-28",
            "idempotency_key": key,
        }
        url = f"{N}/payslips/{slip['id']}/payments"
        assert (await client.post(url, headers=w.accountant, json=body)).status_code == 201
        r = await client.post(url, headers=w.accountant, json={**body, "amount_minor": 500_000})
        assert r.status_code == 409, r.text
        detail = (await client.get(f"{N}/payslips/{slip['id']}", headers=_h(a))).json()
        assert detail["paid_minor"] == 1_000_000 and len(detail["payments"]) == 1

        # cancel: reverse-only cancels approved, not pending; out of scope 404
        async def expense(amount: int) -> dict[str, Any]:
            created = await client.post(
                f"{N}/expenses",
                headers=w.accountant,
                json={
                    "branch_id": str(b0),
                    "category_id": cat,
                    "amount_minor": amount,
                    "expense_date": "2026-12-10",
                },
            )
            return cast("dict[str, Any]", created.json())

        approved = await expense(10_000)
        await client.post(f"{N}/expenses/{approved['id']}/approve", headers=_h(a), json={})
        r = await client.post(
            f"{N}/expenses/{approved['id']}/cancel",
            headers=reverser_far,
            json={"reason": "wrong branch"},
        )
        assert r.status_code == 404, r.text
        r = await client.post(
            f"{N}/expenses/{approved['id']}/cancel",
            headers=reverser,
            json={"reason": "duplicate"},
        )
        assert r.status_code == 200 and r.json()["status"] == "cancelled", r.text
        pending = await expense(20_000)
        r = await client.post(
            f"{N}/expenses/{pending['id']}/cancel", headers=reverser, json={"reason": "no"}
        )
        assert r.status_code == 403, r.text


async def test_security_review_races_and_pnl_scope(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    """Concurrent twin payment = one row, both answered; concurrent
    approve-vs-cancel = one winner, the loser 409s. P&L income covers only
    branches held under both payroll.view and fees.view."""
    import asyncio

    a, _ = two_schools
    b0, b1 = a.branch_ids
    w = await _world(owner_engine, a)
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await _custom_role(conn, "pay_view_b", ("payroll.view",))
        await _custom_role(conn, "fees_view_b", ("fees.view",))
        narrow_uid = await _user(conn, "pay_view_b", b0)  # payroll b0, fees everywhere
        await grant_role(conn, narrow_uid, "fees_view_b")
        narrow = _h(a, narrow_uid)
    async with _flags_on(owner_engine, a, "salaries_expenses"):
        await _structure(client, _h(a), w.sara)
        slip = _slip((await _generate(client, _h(a))).json(), w.sara)
        key = str(uuid4())
        body = {
            "amount_minor": 2_000_000,
            "method": "cash",
            "paid_on": "2026-12-28",
            "idempotency_key": key,
        }
        url = f"{N}/payslips/{slip['id']}/payments"
        both = await asyncio.gather(
            client.post(url, headers=w.accountant, json=body),
            client.post(url, headers=w.accountant, json=body),
        )
        assert [r.status_code for r in both] == [201, 201], [r.text for r in both]
        detail = (await client.get(f"{N}/payslips/{slip['id']}", headers=_h(a))).json()
        assert detail["paid_minor"] == 2_000_000 and len(detail["payments"]) == 1

        cat = (
            await client.post(f"{N}/expense-categories", headers=_h(a), json={"name": "Utilities"})
        ).json()["id"]
        bill = (
            await client.post(
                f"{N}/expenses",
                headers=w.accountant,
                json={
                    "branch_id": str(b0),
                    "category_id": cat,
                    "amount_minor": 10_000,
                    "expense_date": "2026-12-10",
                },
            )
        ).json()
        both = await asyncio.gather(
            client.post(f"{N}/expenses/{bill['id']}/approve", headers=_h(a), json={}),
            client.post(
                f"{N}/expenses/{bill['id']}/cancel", headers=_h(a), json={"reason": "race"}
            ),
        )
        assert sorted(r.status_code for r in both) == [200, 409], [r.text for r in both]

        # one fee collection in branch 1 only; narrow (payroll b0) must not
        # pull it into a whole-school summary, admin still sees it
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            await conn.execute(
                text("UPDATE tenant_modules SET enabled = true WHERE module_key = 'fees'")
            )
            family = await _one(
                conn, "INSERT INTO families (family_no) VALUES ('F-9') RETURNING id"
            )
            student = await _one(
                conn,
                "INSERT INTO students (branch_id, admission_no, family_id, first_name)"
                " VALUES (:b, 'A-9', :f, 'Ali') RETURNING id",
                b=b1,
                f=family,
            )
            cls = await _one(
                conn,
                "INSERT INTO classes (branch_id, name) VALUES (:b, 'Grade 1') RETURNING id",
                b=b1,
            )
            section = await _one(
                conn, "INSERT INTO sections (class_id, name) VALUES (:c, 'A') RETURNING id", c=cls
            )
            head = await _one(conn, "INSERT INTO fee_heads (name) VALUES ('Tuition') RETURNING id")
            session = await _one(conn, "SELECT id FROM academic_sessions WHERE is_current")
            challan = await _one(
                conn,
                "INSERT INTO fee_challans (challan_no, student_id, session_id, section_id,"
                " period, issue_date, due_date, total_minor)"
                " VALUES ('CH-9', :st, :ses, :sec, '2026-12', '2026-12-01', '2026-12-10',"
                " 3000000) RETURNING id",
                st=student,
                ses=session,
                sec=section,
            )
            await conn.execute(
                text(
                    "INSERT INTO fee_challan_items (challan_id, fee_head_id, description,"
                    " amount_minor) VALUES (:ch, :h, 'Tuition', 3000000)"
                ),
                {"ch": challan, "h": head},
            )
            payment = await _one(
                conn,
                "INSERT INTO payments (receipt_no, student_id, method, amount_minor,"
                " received_at, received_by, idempotency_key)"
                " VALUES ('R-9', :st, 'cash', 3000000, '2026-12-15T12:00:00+00:00',"
                " :by, :k) RETURNING id",
                st=student,
                by=a.user_id,
                k=uuid4(),
            )
            await conn.execute(
                text(
                    "INSERT INTO payment_allocations (payment_id, challan_id, amount_minor)"
                    " VALUES (:p, :ch, 3000000)"
                ),
                {"p": payment, "ch": challan},
            )
        s = (await client.get(f"{N}/summary", headers=narrow, params={"period": PERIOD})).json()
        assert s["income_minor"] == 0, s
        s = (await client.get(f"{N}/summary", headers=_h(a), params={"period": PERIOD})).json()
        assert s["income_minor"] == 3_000_000, s
