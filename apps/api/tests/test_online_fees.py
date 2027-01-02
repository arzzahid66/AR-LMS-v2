"""Phase 2 online fees: accounts, parent proof submission, office verify/reject/reverse."""

import asyncio
import base64
import io
from dataclasses import dataclass
from typing import Any
from uuid import uuid4

import httpx
import pytest
from PIL import Image
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.rbac import grant_role
from tests.conftest import TEST_USER_ID, School, set_context
from tests.test_attendance_api import _flags_on, _h, _user
from tests.test_fees_api import TUITION, F, Fees, generate, pay, setup_fees
from tests.test_parent_logins import schools

__all__ = ["schools"]  # fixture
pytestmark = pytest.mark.anyio

ON = f"{F}/online"
P = "/api/v1/parent/children"
TOTAL = TUITION  # monthly challan: tuition only (exam is annual)


def _png(width: int = 200, height: int = 200) -> str:
    out = io.BytesIO()
    Image.new("RGB", (width, height), (20, 120, 60)).save(out, "PNG")
    return base64.b64encode(out.getvalue()).decode()


def _pdf(active: bool = False) -> str:
    body = b"%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\n"
    if active:
        body += b"2 0 obj<</OpenAction<</S/JavaScript/JS(app.alert(1))>>>>endobj\n"
    body += b"trailer<</Root 1 0 R>>\n%%EOF"
    return base64.b64encode(body).decode()


@dataclass
class World:
    f: Fees
    child: str
    challan: str
    parent: dict[str, str]
    accountant: dict[str, str]
    far_principal: dict[str, str]  # all permissions, other branch only


async def _world(client: httpx.AsyncClient, owner: AsyncEngine, school: School) -> World:
    f = await setup_fees(client, owner, school)
    await generate(client, f)
    items = (await client.get(f"{F}/challans", headers=f.h)).json()["items"]
    child = f.students[0]
    challan = next(c["id"] for c in items if c["student_id"] == child)
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        parent_id = await _user(conn, "parent")
        guardian = (
            await conn.execute(
                text(
                    "INSERT INTO guardians (family_id, user_id, first_name, relation, phone)"
                    " SELECT family_id, :u, 'Aslam', 'father', '0300-1234567' FROM students"
                    " WHERE id = :s RETURNING id"
                ),
                {"u": parent_id, "s": child},
            )
        ).scalar_one()
        await conn.execute(
            text("INSERT INTO student_guardians (student_id, guardian_id) VALUES (:s, :g)"),
            {"s": child, "g": guardian},
        )
        accountant_id = await _user(conn, "accountant")
        far_id = await _user(conn, "principal", school.branch_ids[1])
    return World(
        f, child, challan, _h(school, parent_id), _h(school, accountant_id), _h(school, far_id)
    )


async def _enable_accounts(client: httpx.AsyncClient, w: World) -> None:
    for method, number in (("jazzcash", "03001234567"), ("easypaisa", "03451234567")):
        r = await client.put(
            f"{ON}/accounts/{method}",
            headers=w.f.h,
            json={
                "account_title": "Test School",
                "account_number": number,
                "instructions": "Write the challan number in the note.",
                "is_enabled": True,
            },
        )
        assert r.status_code == 200, r.text


def _submit_body(w: World, **kw: Any) -> dict[str, Any]:
    return {
        "challan_id": w.challan,
        "method": "jazzcash",
        "amount_minor": TOTAL,
        "reference": "TXN-1001",
        "payer_name": "Aslam",
        "payer_phone": "0300-1234567",
        "paid_on": w.f.today.isoformat(),
        "proof_base64": _png(),
        "idempotency_key": str(uuid4()),
        **kw,
    }


async def _submit(client: httpx.AsyncClient, w: World, **kw: Any) -> httpx.Response:
    return await client.post(
        f"{P}/{w.child}/online-fees", headers=w.parent, json=_submit_body(w, **kw)
    )


async def test_flag_off_and_account_permissions(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, schools: tuple[School, School]
) -> None:
    a, _b = schools
    w = await _world(client, owner_engine, a)
    # Flag off: office and parent routes refuse, even for the admin/parent.
    assert (await client.get(f"{ON}/accounts", headers=w.f.h)).status_code == 403
    assert (await client.get(f"{ON}/submissions", headers=w.f.h)).status_code == 403
    assert (await client.get(f"{P}/{w.child}/online-fees", headers=w.parent)).status_code == 403
    assert (await _submit(client, w)).status_code == 403
    async with _flags_on(owner_engine, a, "online_fees"):
        # Accountant verifies but cannot redirect where parents send money.
        r = await client.put(
            f"{ON}/accounts/jazzcash",
            headers=w.accountant,
            json={"account_title": "X", "account_number": "03009999999", "is_enabled": True},
        )
        assert r.status_code == 403
        # Branch-scoped principal cannot change school-wide accounts either.
        r = await client.put(
            f"{ON}/accounts/jazzcash",
            headers=w.far_principal,
            json={"account_title": "X", "account_number": "03009999999", "is_enabled": True},
        )
        assert r.status_code == 403
        await _enable_accounts(client, w)
        # Bank needs a bank name; disabled bank stays hidden from parents.
        r = await client.put(
            f"{ON}/accounts/bank",
            headers=w.f.h,
            json={"account_title": "Test School", "account_number": "PK00TEST", "is_enabled": True},
        )
        assert r.status_code == 422
        parent_view = (await client.get(f"{P}/{w.child}/online-fees", headers=w.parent)).json()
        assert [x["method"] for x in parent_view["accounts"]] == ["jazzcash", "easypaisa"]
        assert parent_view["submissions"] == []
        # Another child is not this parent's to pay for.
        other = w.f.students[1]
        assert (await client.get(f"{P}/{other}/online-fees", headers=w.parent)).status_code == 404


async def test_submit_verify_partial_and_reverse(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, schools: tuple[School, School]
) -> None:
    a, _b = schools
    w = await _world(client, owner_engine, a)
    async with _flags_on(owner_engine, a, "online_fees"):
        await _enable_accounts(client, w)
        half = TOTAL // 2
        body = _submit_body(w, amount_minor=half)
        r = await client.post(f"{P}/{w.child}/online-fees", headers=w.parent, json=body)
        assert r.status_code == 201, r.text
        sub = r.json()
        assert sub["status"] == "pending" and sub["receipt_no"] is None
        # Retry with the same key returns the same claim, nothing duplicated.
        r = await client.post(f"{P}/{w.child}/online-fees", headers=w.parent, json=body)
        assert r.status_code == 200 and r.json()["id"] == sub["id"]
        # Same reference again (new key) is refused while pending.
        r = await _submit(client, w, amount_minor=half)
        assert r.status_code == 409
        # Office queue + proof; far-branch principal sees nothing.
        queue = (await client.get(f"{ON}/submissions", headers=w.accountant)).json()
        assert queue["total"] == 1 and queue["items"][0]["can_verify"] is True
        far = (await client.get(f"{ON}/submissions", headers=w.far_principal)).json()
        assert far["total"] == 0
        assert (
            await client.get(f"{ON}/submissions/{sub['id']}", headers=w.far_principal)
        ).status_code == 404
        proof = await client.get(f"{ON}/submissions/{sub['id']}/proof", headers=w.accountant)
        assert proof.status_code == 200
        assert proof.headers["content-type"].startswith("image/png")
        assert proof.headers["x-content-type-options"] == "nosniff"
        assert proof.headers["cache-control"] == "no-store"
        # Verify allocates exactly the claimed paisa; double verify is a no-op.
        r = await client.post(f"{ON}/submissions/{sub['id']}/verify", headers=w.accountant)
        assert r.status_code == 200, r.text
        verified = r.json()
        assert verified["status"] == "verified" and verified["receipt_no"]
        r = await client.post(f"{ON}/submissions/{sub['id']}/verify", headers=w.accountant)
        assert r.status_code == 200 and r.json()["receipt_no"] == verified["receipt_no"]
        history = (await client.get(f"{F}/students/{w.child}", headers=w.f.h)).json()
        assert history["balance_minor"] == TOTAL - half
        online_payments = [p for p in history["payments"] if p["method"] == "jazzcash"]
        assert len(online_payments) == 1 and online_payments[0]["amount_minor"] == half
        # Parent sees verified + receipt; collection counts it as non-cash.
        parent_view = (await client.get(f"{P}/{w.child}/online-fees", headers=w.parent)).json()
        assert parent_view["submissions"][0]["status"] == "verified"
        today = (await client.get(f"{F}/collections/today", headers=w.f.h)).json()
        assert today["bank_minor"] == half and today["cash_minor"] == 0
        # Accountant cannot reverse money; admin reverses with a reason.
        r = await client.post(
            f"{ON}/submissions/{sub['id']}/reverse",
            headers=w.accountant,
            json={"reason": "wrong account"},
        )
        assert r.status_code == 403
        r = await client.post(
            f"{ON}/submissions/{sub['id']}/reverse",
            headers=w.f.h,
            json={"reason": "paid to the wrong account"},
        )
        assert r.status_code == 200 and r.json()["status"] == "reversed"
        history = (await client.get(f"{F}/students/{w.child}", headers=w.f.h)).json()
        assert history["balance_minor"] == TOTAL
        parent_view = (await client.get(f"{P}/{w.child}/online-fees", headers=w.parent)).json()
        assert parent_view["submissions"][0]["status"] == "reversed"
        assert parent_view["submissions"][0]["decision_reason"] == "paid to the wrong account"


async def test_reject_frees_reference_and_overpay_guards(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, schools: tuple[School, School]
) -> None:
    a, _b = schools
    w = await _world(client, owner_engine, a)
    async with _flags_on(owner_engine, a, "online_fees"):
        await _enable_accounts(client, w)
        # More than the balance, a disabled method and a future date all refuse.
        assert (await _submit(client, w, amount_minor=TOTAL + 100)).status_code == 422
        assert (await _submit(client, w, method="bank")).status_code == 422
        future = (w.f.today.replace(day=28) if w.f.today.day < 28 else w.f.today).isoformat()
        if future != w.f.today.isoformat():
            assert (await _submit(client, w, paid_on=future)).status_code == 422
        sub = (await _submit(client, w)).json()
        # Balance drops below the claim before verification: verify refuses.
        await pay(client, w.f, w.child, 100_000)
        r = await client.post(f"{ON}/submissions/{sub['id']}/verify", headers=w.accountant)
        assert r.status_code == 409
        # Reject needs a reason; afterwards the same reference can resubmit.
        r = await client.post(
            f"{ON}/submissions/{sub['id']}/reject", headers=w.accountant, json={"reason": " "}
        )
        assert r.status_code == 422
        r = await client.post(
            f"{ON}/submissions/{sub['id']}/reject",
            headers=w.accountant,
            json={"reason": "amount does not match the screenshot"},
        )
        assert r.status_code == 200 and r.json()["status"] == "rejected"
        r = await _submit(client, w, amount_minor=TOTAL - 100_000)
        assert r.status_code == 201, r.text
        r = await client.post(f"{ON}/submissions/{r.json()['id']}/verify", headers=w.accountant)
        assert r.status_code == 200 and r.json()["status"] == "verified"
        history = (await client.get(f"{F}/students/{w.child}", headers=w.f.h)).json()
        assert history["balance_minor"] == 0


async def test_proof_validation_and_cross_tenant(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, schools: tuple[School, School]
) -> None:
    a, b = schools
    w = await _world(client, owner_engine, a)
    async with _flags_on(owner_engine, a, "online_fees"):
        await _enable_accounts(client, w)
        # Not an image/PDF, an active PDF and a tiny image are refused.
        junk = base64.b64encode(b"hello, definitely not a proof").decode()
        assert (await _submit(client, w, proof_base64=junk)).status_code == 422
        assert (await _submit(client, w, proof_base64=_pdf(active=True))).status_code == 422
        assert (await _submit(client, w, proof_base64=_png(10, 10))).status_code == 422
        assert (await _submit(client, w, proof_base64="!!!not-base64!!!")).status_code == 422
        # A plain PDF receipt is accepted and served as an attachment.
        r = await _submit(
            client, w, proof_base64=_pdf(), reference="BANK-REF-9", method="easypaisa"
        )
        assert r.status_code == 201, r.text
        sub_id = r.json()["id"]
        proof = await client.get(f"{ON}/submissions/{sub_id}/proof", headers=w.accountant)
        assert proof.headers["content-type"].startswith("application/pdf")
        assert "attachment" in proof.headers["content-disposition"]
        # The same reference in another school is a different claim entirely:
        # school B's admin cannot see school A's submission at all.
        r = await client.get(f"{ON}/submissions/{sub_id}", headers=_h(b))
        assert r.status_code in (403, 404)  # flag not piloted for B, or not found
        async with _flags_on(owner_engine, b, "online_fees"):
            r = await client.get(f"{ON}/submissions/{sub_id}", headers=_h(b))
            assert r.status_code == 404
            r = await client.get(f"{ON}/submissions/{sub_id}/proof", headers=_h(b))
            assert r.status_code == 404
        # Audit log carries no reference, payer phone or proof bytes.
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            rows = (
                await conn.execute(
                    text(
                        "SELECT coalesce(before::text, '') || coalesce(after::text, '')"
                        " FROM audit_log WHERE table_name LIKE 'online_payment%'"
                    )
                )
            ).scalars()
            blob = " ".join(rows)
        assert "BANK-REF-9" not in blob
        assert "0300-1234567" not in blob
        assert "03001234567" not in blob  # destination account number redacted too


async def test_parallel_verify_allocates_once(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, schools: tuple[School, School]
) -> None:
    a, _b = schools
    w = await _world(client, owner_engine, a)
    async with _flags_on(owner_engine, a, "online_fees"):
        await _enable_accounts(client, w)
        sub = (await _submit(client, w)).json()
        results = await asyncio.gather(
            client.post(f"{ON}/submissions/{sub['id']}/verify", headers=w.accountant),
            client.post(f"{ON}/submissions/{sub['id']}/verify", headers=w.f.h),
        )
        assert [r.status_code for r in results] == [200, 200]
        assert results[0].json()["receipt_no"] == results[1].json()["receipt_no"]
        history = (await client.get(f"{F}/students/{w.child}", headers=w.f.h)).json()
        assert history["balance_minor"] == 0
        assert len([p for p in history["payments"] if p["method"] == "jazzcash"]) == 1


async def test_payer_phone_masked_for_fees_view_only(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, schools: tuple[School, School]
) -> None:
    a, _b = schools
    w = await _world(client, owner_engine, a)
    async with _flags_on(owner_engine, a, "online_fees"):
        await _enable_accounts(client, w)
        sub = (await _submit(client, w)).json()
        assert sub["payer_phone"] == "0300-1234567"  # the parent's own, whole
        # A fees.view-only role, and one whose fees.manage is the other branch.
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            role = (
                await conn.execute(
                    text(
                        "INSERT INTO roles (key, name) VALUES ('fees_viewer', 'Fees viewer')"
                        " RETURNING id"
                    )
                )
            ).scalar_one()
            await conn.execute(
                text(
                    "INSERT INTO role_permissions (role_id, permission_key)"
                    " VALUES (:r, 'fees.view')"
                ),
                {"r": role},
            )
            viewer = _h(a, await _user(conn, "fees_viewer"))
            elsewhere_id = await _user(conn, "fees_viewer")
            await grant_role(conn, elsewhere_id, "accountant", a.branch_ids[1])
            elsewhere = _h(a, elsewhere_id)
        for headers in (viewer, elsewhere):
            listed = (await client.get(f"{ON}/submissions", headers=headers)).json()["items"]
            assert listed[0]["payer_phone"] == "****-****567"
            one = (await client.get(f"{ON}/submissions/{sub['id']}", headers=headers)).json()
            assert one["payer_phone"] == "****-****567"
            assert one["can_verify"] is False
        # fees.manage in the branch (accountant, admin) stays whole.
        for headers in (w.accountant, w.f.h):
            one = (await client.get(f"{ON}/submissions/{sub['id']}", headers=headers)).json()
            assert one["payer_phone"] == "0300-1234567"
        # The parent still sees their own number whole.
        mine = (await client.get(f"{P}/{w.child}/online-fees", headers=w.parent)).json()
        assert mine["submissions"][0]["payer_phone"] == "0300-1234567"


async def test_proof_goes_to_r2_when_configured(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    schools: tuple[School, School],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """R2 configured (mocked bucket): proof bytes land in R2 under the
    tenant prefix, the DB row holds only the key, and both authorised
    proof endpoints still serve the bytes (never a public URL)."""
    from app.core.storage import service
    from tests.test_r2_storage import _mock_bucket

    a, _b = schools
    w = await _world(client, owner_engine, a)
    storage, objects, _seen = _mock_bucket()
    monkeypatch.setattr(service, "get_storage", lambda: storage)
    async with _flags_on(owner_engine, a, "online_fees"):
        await _enable_accounts(client, w)
        r = await _submit(client, w)
        assert r.status_code == 201, r.text
        sub_id = r.json()["id"]
        (proof_path,) = objects
        assert f"/tenants/{a.id}/payment-proofs/{sub_id}/proof-" in proof_path
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id)
            row = (
                await conn.execute(text("SELECT data, storage_key FROM online_payment_proofs"))
            ).one()
        assert row.data is None and row.storage_key in proof_path
        office = await client.get(f"{ON}/submissions/{sub_id}/proof", headers=w.accountant)
        assert office.status_code == 200
        assert office.headers["cache-control"] == "no-store"
        mine = await client.get(f"{P}/{w.child}/online-fees/{sub_id}/proof", headers=w.parent)
        assert mine.status_code == 200 and mine.content == office.content
