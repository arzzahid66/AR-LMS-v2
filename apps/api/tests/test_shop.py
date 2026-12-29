"""Phase 3 school shop POS + inventory v1.

Branch products, insert-only stock ledger, POS sale with snapshotted prices
and receipt number, idempotent double-tap, reverse-only correction, and
branch/tenant isolation. Money is bigint paisa throughout.
"""

from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.passwords import hash_password
from app.core.rbac import grant_role
from app.core.tokens import create_access_token
from tests.conftest import TEST_USER_ID, School, set_context
from tests.test_attendance_api import _flags_on

pytestmark = pytest.mark.anyio

T = "/api/v1/shop"
_HASH = hash_password("shop-test-pass-2026")


async def _user_with(
    owner: AsyncEngine, school: School, role_key: str, branch: UUID | None = None
) -> dict[str, str]:
    uid = uuid4()
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        await conn.execute(
            text("INSERT INTO users (id, username, password_hash) VALUES (:id, :u, :h)"),
            {"id": uid, "u": f"{role_key}-{uid.hex[:8]}", "h": _HASH},
        )
        await grant_role(conn, uid, role_key, branch)
    token, _ = create_access_token(uid, school.id, 0)
    return {"Host": school.host, "Authorization": f"Bearer {token}"}


async def _module_on(owner: AsyncEngine, school: School) -> None:
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        await conn.execute(
            text(
                "INSERT INTO tenant_modules (tenant_id, module_key, enabled)"
                " VALUES (:t, 'shop', true)"
                " ON CONFLICT (tenant_id, module_key) DO UPDATE SET enabled = true"
            ),
            {"t": school.id},
        )


def _product(branch: UUID, **over: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "branch_id": str(branch),
        "name": "Notebook (200 pages)",
        "sku": "NB-200",
        "category": "Stationery",
        "sale_price_minor": 25000,  # Rs 250
        "cost_price_minor": 18000,
        "low_stock_threshold": 5,
        "opening_qty": 10,
    }
    body.update(over)
    return body


async def test_shop_pos_stock_and_reversal(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
) -> None:
    school, other = two_schools
    admin = school.headers()
    branch, branch2 = school.branch_ids

    # Module + flag off: every route refuses.
    assert (await client.get(f"{T}/products", headers=admin)).status_code == 403
    assert (await client.get(f"{T}/summary", headers=admin)).status_code == 403

    await _module_on(owner_engine, school)
    async with _flags_on(owner_engine, school, "school_shop"):
        # Create product with opening stock; duplicate SKU in branch conflicts.
        created = await client.post(f"{T}/products", headers=admin, json=_product(branch))
        assert created.status_code == 201, created.text
        notebook = created.json()
        assert notebook["stock_qty"] == 10
        assert notebook["sale_price_minor"] == 25000
        dup = await client.post(f"{T}/products", headers=admin, json=_product(branch))
        assert dup.status_code == 409
        # Same SKU in the other branch is a different product (allowed).
        other_branch = await client.post(
            f"{T}/products", headers=admin, json=_product(branch2, opening_qty=3)
        )
        assert other_branch.status_code == 201, other_branch.text

        pen = (
            await client.post(
                f"{T}/products",
                headers=admin,
                json=_product(
                    branch,
                    name="Blue pen",
                    sku="PEN-B",
                    sale_price_minor=5000,
                    cost_price_minor=3000,
                    opening_qty=2,
                ),
            )
        ).json()

        # POS sale: 2 notebooks + 1 pen = Rs 550, tendered Rs 1000 -> Rs 450 change.
        request_id = str(uuid4())
        sale_body = {
            "branch_id": str(branch),
            "items": [
                {"product_id": notebook["id"], "qty": 2},
                {"product_id": pen["id"], "qty": 1},
            ],
            "payment_method": "cash",
            "tendered_minor": 100000,
            "customer_name": "Ali (Grade 5)",
            "customer_class": "Grade 5",
            "client_request_id": request_id,
        }
        sale = await client.post(f"{T}/sales", headers=admin, json=sale_body)
        assert sale.status_code == 201, sale.text
        receipt = sale.json()
        assert receipt["receipt_no"] == "SHOP-000001"
        assert receipt["total_minor"] == 55000
        assert receipt["change_minor"] == 45000
        assert receipt["status"] == "completed"
        assert len(receipt["items"]) == 2

        # Double-tap with the same request id returns the same receipt, no new sale.
        again = await client.post(f"{T}/sales", headers=admin, json=sale_body)
        assert again.status_code == 201
        assert again.json()["id"] == receipt["id"]
        sales = (await client.get(f"{T}/sales", headers=admin)).json()
        assert len(sales) == 1

        # Stock went down; summary counts today's completed sale.
        products = (await client.get(f"{T}/products?branch_id={branch}", headers=admin)).json()
        stock = {p["sku"]: p["stock_qty"] for p in products}
        assert stock == {"NB-200": 8, "PEN-B": 1}
        summary = (await client.get(f"{T}/summary", headers=admin)).json()
        assert summary["today_sales_count"] == 1
        assert summary["today_total_minor"] == 55000
        assert summary["low_stock_count"] >= 1  # pen at 1 <= threshold 5

        # Cannot sell more than stock, cannot underpay, non-cash must be exact.
        too_many = dict(
            sale_body, client_request_id=str(uuid4()), items=[{"product_id": pen["id"], "qty": 5}]
        )
        assert (await client.post(f"{T}/sales", headers=admin, json=too_many)).status_code == 409
        underpaid = dict(sale_body, client_request_id=str(uuid4()), tendered_minor=1000)
        assert (await client.post(f"{T}/sales", headers=admin, json=underpaid)).status_code == 409
        jazz = dict(sale_body, client_request_id=str(uuid4()), payment_method="jazzcash")
        assert (await client.post(f"{T}/sales", headers=admin, json=jazz)).status_code == 409

        # Stock-in purchase + reasoned adjustment; adjustment needs a reason
        # and cannot take stock below zero.
        stocked = await client.post(
            f"{T}/products/{pen['id']}/stock",
            headers=admin,
            json={
                "kind": "purchase",
                "qty": 20,
                "unit_cost_minor": 3000,
                "reference": "Supplier bill 44",
            },
        )
        assert stocked.status_code == 201, stocked.text
        assert stocked.json()["stock_qty"] == 21
        no_reason = await client.post(
            f"{T}/products/{pen['id']}/stock",
            headers=admin,
            json={"kind": "adjustment_out", "qty": 1},
        )
        assert no_reason.status_code == 422
        below_zero = await client.post(
            f"{T}/products/{pen['id']}/stock",
            headers=admin,
            json={"kind": "adjustment_out", "qty": 99, "reason": "Damaged"},
        )
        assert below_zero.status_code == 409
        movements = (await client.get(f"{T}/products/{pen['id']}/movements", headers=admin)).json()
        assert [m["kind"] for m in movements] == ["purchase", "sale", "opening"]

        # Price edit does not rewrite the sold receipt.
        patched = await client.patch(
            f"{T}/products/{notebook['id']}", headers=admin, json={"sale_price_minor": 30000}
        )
        assert patched.status_code == 200
        reread = (await client.get(f"{T}/sales/{receipt['id']}", headers=admin)).json()
        assert reread["total_minor"] == 55000

        # Accountant runs the counter but cannot reverse; teacher has no access.
        accountant = await _user_with(owner_engine, school, "accountant")
        teacher = await _user_with(owner_engine, school, "teacher")
        assert (await client.get(f"{T}/products", headers=teacher)).status_code == 403
        denied = await client.post(
            f"{T}/sales/{receipt['id']}/reverse",
            headers=accountant,
            json={"reason": "Wrong item"},
        )
        assert denied.status_code == 403

        # Branch-scoped accountant sees only their branch.
        scoped = await _user_with(owner_engine, school, "accountant", branch2)
        scoped_products = (await client.get(f"{T}/products", headers=scoped)).json()
        assert {p["branch_id"] for p in scoped_products} == {str(branch2)}
        assert (await client.get(f"{T}/sales/{receipt['id']}", headers=scoped)).status_code == 404

        # Reverse (principal/admin): stock back, summary drops, second reverse 409.
        reversed_sale = await client.post(
            f"{T}/sales/{receipt['id']}/reverse",
            headers=admin,
            json={"reason": "Parent returned the items"},
        )
        assert reversed_sale.status_code == 200, reversed_sale.text
        assert reversed_sale.json()["status"] == "reversed"
        products = (await client.get(f"{T}/products?branch_id={branch}", headers=admin)).json()
        stock = {p["sku"]: p["stock_qty"] for p in products}
        assert stock == {"NB-200": 10, "PEN-B": 22}
        summary = (await client.get(f"{T}/summary", headers=admin)).json()
        assert summary["today_sales_count"] == 0
        assert summary["today_total_minor"] == 0
        assert summary["today_reversed_count"] == 1
        second = await client.post(
            f"{T}/sales/{receipt['id']}/reverse", headers=admin, json={"reason": "Again"}
        )
        assert second.status_code == 409

        # Cross-tenant: the other school (module+flag on there too) sees nothing.
        await _module_on(owner_engine, other)
        async with _flags_on(owner_engine, other, "school_shop"):
            other_admin = other.headers()
            assert (await client.get(f"{T}/products", headers=other_admin)).json() == []
            assert (
                await client.get(f"{T}/sales/{receipt['id']}", headers=other_admin)
            ).status_code == 404
