"""Salaries: structures, monthly payslips, salary payments, own payslip, P&L.

A salary structure is insert-only history per staff member (basic +
allowances - deductions, bigint paisa, effective month); the newest version
at or before a month applies to that month. Generating a month snapshots the
applicable structure into one live payslip per active staff member:
re-generating is idempotent, a changed structure voids + replaces a slip
only while it has no payment rows, and a slip with payments is immutable
(reported as skipped). Salary payments are partial-allowed, insert/reverse
only, never over the slip's net (service lock + DB trigger).

Permissions: payroll.view reads in branch scope, payroll.manage writes
structures/generates/pays, payroll.reverse reverses a salary payment (and
cancels an approved expense, in expenses.py), payroll.approve decides
expenses. A staff login reads only its own payslips through /my-payslips
(linked staff record, no permission needed, diary/leave pattern). Ids
outside the caller's branches answer 404, never 403.

The P&L summary reads fee collections read-only from the fees tables (the
dashboard pattern: modules never import each other), and only when the fees
module is on and the caller holds fees.view; otherwise income is null rather
than leaking fee totals to a payroll-only login.

Gated by module `payroll` (router mount) and flag `salaries_expenses` (here).
"""

from datetime import date, datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from app.core.csvfile import NO_STORE
from app.core.flags import require_flag
from app.core.rbac import (
    DENIED,
    Access,
    OwnStaff,
    branch_in_scope,
    guard,
    load_access,
    not_found,
    require_staff,
)
from app.core.tenancy import CurrentTenantDB
from app.modules.payroll.common import (
    ERRORS,
    FLAG,
    MANAGE,
    REVERSE,
    VIEW,
    NoNul,
    Note,
    Paisa,
    Period,
    PositivePaisa,
    Reason,
    conflict,
    intersect_scopes,
    month_bounds,
    school_today,
    scope_ids,
)

Method = Literal["cash", "bank"]
PayslipStatus = Literal["unpaid", "partial", "paid", "void"]


async def _no_store(response: Response) -> None:
    response.headers.update(NO_STORE)


router = APIRouter(
    tags=["payroll"],
    responses=ERRORS,
    dependencies=[Depends(require_flag(FLAG)), Depends(_no_store)],
)


# ---- Pickers (payroll-scoped, least privilege) ----


class PickerBranch(BaseModel):
    id: UUID
    name: str


class PickerStaff(BaseModel):
    id: UUID
    name: str
    employee_no: str
    branch_id: UUID


class PayrollPickers(BaseModel):
    branches: list[PickerBranch]
    staff: list[PickerStaff]
    school_wide: bool  # all-branches manage: may create whole-school categories


@router.get("/pickers", operation_id="payrollPickers")
async def pickers(db: CurrentTenantDB, access: Annotated[Access, guard(MANAGE)]) -> PayrollPickers:
    """Branch/staff choices for the payroll forms, in manage scope only.

    Deliberately not the staff/branches list APIs: the default accountant
    holds neither staff.view nor branches.view, and seeding staff.view would
    also open staff attendance and private leave reasons. Names and employee
    numbers are all a salary form needs, and the accountant already sees them
    on every structure and payslip.
    """
    scope = scope_ids(access, MANAGE)
    branches = (
        await db.session.execute(
            text(
                "SELECT id, name FROM branches WHERE is_active"
                " AND (CAST(:scope AS uuid[]) IS NULL OR id = ANY(:scope))"
                " ORDER BY is_main DESC, name, id"
            ),
            {"scope": scope},
        )
    ).all()
    staff = (
        await db.session.execute(
            text(
                "SELECT id, name, employee_no, branch_id FROM staff"
                " WHERE status = 'active'"
                " AND (CAST(:scope AS uuid[]) IS NULL OR branch_id = ANY(:scope))"
                " ORDER BY name, id"
            ),
            {"scope": scope},
        )
    ).all()
    return PayrollPickers(
        branches=[PickerBranch.model_validate(r._asdict()) for r in branches],
        staff=[PickerStaff.model_validate(r._asdict()) for r in staff],
        school_wide=access.has_global(MANAGE),
    )


# ---- Salary structures (insert-only versions) ----


class SalaryStructureCreate(BaseModel):
    staff_id: UUID
    effective_month: Period
    basic_minor: Paisa
    allowances_minor: Paisa = 0
    deductions_minor: Paisa = 0
    note: Note | None = None

    @model_validator(mode="after")
    def _net(self) -> "SalaryStructureCreate":
        if self.deductions_minor > self.basic_minor + self.allowances_minor:
            raise ValueError("deductions cannot be more than basic plus allowances")
        return self


class SalaryStructure(BaseModel):
    id: UUID
    staff_id: UUID
    staff_name: str
    employee_no: str
    branch_id: UUID
    effective_month: str
    basic_minor: int
    allowances_minor: int
    deductions_minor: int
    net_minor: int
    note: str | None
    created_at: datetime


_STRUCTURE_SELECT = (
    "SELECT "
    "s.id, s.staff_id, st.name AS staff_name, st.employee_no, s.branch_id,"
    " s.effective_month, s.basic_minor, s.allowances_minor, s.deductions_minor,"
    " s.basic_minor + s.allowances_minor - s.deductions_minor AS net_minor,"
    " s.note, s.created_at FROM salary_structures s JOIN staff st ON st.id = s.staff_id"
)


@router.get("/structures", operation_id="payrollListStructures")
async def list_structures(
    db: CurrentTenantDB,
    access: Annotated[Access, guard(VIEW)],
    staff_id: UUID | None = None,
    branch_id: UUID | None = None,
) -> list[SalaryStructure]:
    """Every structure version in scope, newest version first per staff member
    (history is the point: nothing here is ever edited)."""
    if branch_id is not None and not branch_in_scope(access, VIEW, branch_id):
        raise not_found("branch")
    rows = (
        await db.session.execute(
            text(
                _STRUCTURE_SELECT
                + " WHERE (CAST(:scope AS uuid[]) IS NULL OR s.branch_id = ANY(:scope))"
                " AND (CAST(:staff AS uuid) IS NULL OR s.staff_id = :staff)"
                " AND (CAST(:branch AS uuid) IS NULL OR s.branch_id = :branch)"
                " ORDER BY st.name, s.effective_month DESC, s.created_at DESC, s.id DESC"
            ),
            {"scope": scope_ids(access, VIEW), "staff": staff_id, "branch": branch_id},
        )
    ).all()
    return [SalaryStructure.model_validate(r._asdict()) for r in rows]


@router.post("/structures", status_code=201, operation_id="payrollCreateStructure")
async def create_structure(
    body: SalaryStructureCreate,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> SalaryStructure:
    staff = (
        await db.session.execute(
            text("SELECT branch_id FROM staff WHERE id = :id"), {"id": body.staff_id}
        )
    ).first()
    if staff is None or not branch_in_scope(access, MANAGE, staff.branch_id):
        raise not_found("staff member")
    row = (
        await db.session.execute(
            text(
                "INSERT INTO salary_structures (staff_id, branch_id, effective_month,"
                " basic_minor, allowances_minor, deductions_minor, note)"
                " VALUES (:staff, :branch, :month, :basic, :allow, :deduct, :note)"
                " RETURNING id"
            ),
            {
                "staff": body.staff_id,
                "branch": staff.branch_id,
                "month": body.effective_month,
                "basic": body.basic_minor,
                "allow": body.allowances_minor,
                "deduct": body.deductions_minor,
                "note": body.note,
            },
        )
    ).one()
    created = (
        await db.session.execute(
            text(_STRUCTURE_SELECT + " WHERE s.id = :id"),
            {"id": row.id},
        )
    ).one()
    return SalaryStructure.model_validate(created._asdict())


# ---- Payslips ----


class Payslip(BaseModel):
    id: UUID
    staff_id: UUID
    staff_name: str
    employee_no: str
    branch_id: UUID
    structure_id: UUID
    period: str
    basic_minor: int
    allowances_minor: int
    deductions_minor: int
    net_minor: int
    paid_minor: int  # computed from salary_payments, reversals included
    balance_minor: int  # 0 for a void slip
    status: PayslipStatus
    created_at: datetime


class SalaryPayment(BaseModel):
    id: UUID
    payslip_id: UUID
    method: Method
    amount_minor: int  # negative on a reversal
    paid_on: date
    reference: str | None
    reason: str | None
    reverses_payment_id: UUID | None
    reversed_by_payment_id: UUID | None
    created_at: datetime


class PayslipDetail(Payslip):
    payments: list[SalaryPayment]


_PAYSLIP_SELECT = (
    "SELECT "
    "p.id, p.staff_id, st.name AS staff_name, st.employee_no, p.branch_id,"
    " p.structure_id, p.period, p.basic_minor, p.allowances_minor,"
    " p.deductions_minor, p.net_minor, pay.paid AS paid_minor,"
    " CASE WHEN p.voided_at IS NULL THEN p.net_minor - pay.paid ELSE 0 END"
    "   AS balance_minor,"
    " CASE WHEN p.voided_at IS NOT NULL THEN 'void'"
    "   WHEN pay.paid >= p.net_minor THEN 'paid'"
    "   WHEN pay.paid > 0 THEN 'partial' ELSE 'unpaid' END AS status,"
    " p.created_at"
)
_PAYSLIP_SELECT += (
    " FROM payslips p JOIN staff st ON st.id = p.staff_id"
    " CROSS JOIN LATERAL (SELECT coalesce(sum(amount_minor), 0)::bigint AS paid"
    "   FROM salary_payments WHERE payslip_id = p.id) pay"
)


async def _payslips(
    db: CurrentTenantDB,
    *,
    scope: list[UUID] | None,
    period: str | None = None,
    branch_id: UUID | None = None,
    staff_id: UUID | None = None,
    payslip_id: UUID | None = None,
    include_void: bool = False,
) -> list[Payslip]:
    rows = (
        await db.session.execute(
            text(
                _PAYSLIP_SELECT
                + " WHERE (CAST(:scope AS uuid[]) IS NULL OR p.branch_id = ANY(:scope))"
                " AND (CAST(:period AS text) IS NULL OR p.period = :period)"
                " AND (CAST(:branch AS uuid) IS NULL OR p.branch_id = :branch)"
                " AND (CAST(:staff AS uuid) IS NULL OR p.staff_id = :staff)"
                " AND (CAST(:id AS uuid) IS NULL OR p.id = :id)"
                " AND (:void OR p.voided_at IS NULL)"
                " ORDER BY p.period DESC, st.name, p.created_at"
            ),
            {
                "scope": scope,
                "period": period,
                "branch": branch_id,
                "staff": staff_id,
                "id": payslip_id,
                "void": include_void,
            },
        )
    ).all()
    return [Payslip.model_validate(r._asdict()) for r in rows]


async def _payments(db: CurrentTenantDB, payslip_id: UUID) -> list[SalaryPayment]:
    rows = (
        await db.session.execute(
            text(
                "SELECT sp.id, sp.payslip_id, sp.method, sp.amount_minor, sp.paid_on,"
                " sp.reference, sp.reason, sp.reverses_payment_id,"
                " r.id AS reversed_by_payment_id, sp.created_at"
                " FROM salary_payments sp"
                " LEFT JOIN salary_payments r ON r.reverses_payment_id = sp.id"
                " WHERE sp.payslip_id = :id ORDER BY sp.paid_on, sp.created_at, sp.id"
            ),
            {"id": payslip_id},
        )
    ).all()
    return [SalaryPayment.model_validate(r._asdict()) for r in rows]


async def _detail(db: CurrentTenantDB, slip: Payslip) -> PayslipDetail:
    return PayslipDetail(**slip.model_dump(), payments=await _payments(db, slip.id))


@router.get("/payslips", operation_id="payrollListPayslips")
async def list_payslips(
    db: CurrentTenantDB,
    access: Annotated[Access, guard(VIEW)],
    period: Annotated[Period | None, Query()] = None,
    branch_id: UUID | None = None,
    staff_id: UUID | None = None,
) -> list[Payslip]:
    if branch_id is not None and not branch_in_scope(access, VIEW, branch_id):
        raise not_found("branch")
    return await _payslips(
        db, scope=scope_ids(access, VIEW), period=period, branch_id=branch_id, staff_id=staff_id
    )


@router.get("/payslips/{payslip_id}", operation_id="payrollGetPayslip")
async def get_payslip(
    payslip_id: UUID, db: CurrentTenantDB, access: Annotated[Access, guard(VIEW)]
) -> PayslipDetail:
    found = await _payslips(
        db, scope=scope_ids(access, VIEW), payslip_id=payslip_id, include_void=True
    )
    if not found:
        raise not_found("payslip")
    return await _detail(db, found[0])


class GenerateRequest(BaseModel):
    period: Period
    branch_id: UUID | None = None  # default: every branch in manage scope


class GenerateResult(BaseModel):
    period: str
    created: int
    regenerated: int  # changed structure, unpaid slip voided + replaced
    unchanged: int  # slip already matches the applicable structure
    skipped_paid: int  # changed structure but payments exist: slip kept as-is
    payslips: list[Payslip]


async def require_generator(db: CurrentTenantDB) -> Access:
    """Generate is a bulk write whose answer is every salary in scope, so it
    needs payroll.view as well as payroll.manage (the office screen already
    needs view; a manage-only custom role must not read salaries this way)."""
    if db.user_id is None:  # unreachable: CurrentTenantDB always authenticates
        raise HTTPException(status_code=401, detail="not authenticated")
    access = await load_access(db.session, db.user_id)
    if not (access.has(VIEW) and access.has(MANAGE)):
        raise HTTPException(status_code=403, detail=DENIED)
    return access


require_generator.permission = MANAGE  # type: ignore[attr-defined]  # route-coverage test


@router.post("/payslips/generate", operation_id="payrollGeneratePayslips")
async def generate_payslips(
    body: GenerateRequest,
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_generator)],
) -> GenerateResult:
    """One live payslip per active staff member with a structure effective at
    or before the month, in branches the caller may both view and manage.
    Safe to re-run."""
    scope = intersect_scopes(scope_ids(access, MANAGE), scope_ids(access, VIEW))
    if body.branch_id is not None and scope is not None and body.branch_id not in scope:
        raise not_found("branch")
    candidates = (
        await db.session.execute(
            text(
                "SELECT st.id AS staff_id, st.branch_id, s.id AS structure_id,"
                " s.basic_minor, s.allowances_minor, s.deductions_minor"
                " FROM staff st"
                " JOIN LATERAL (SELECT * FROM salary_structures ss"
                "   WHERE ss.staff_id = st.id AND ss.effective_month <= :period"
                "   ORDER BY ss.effective_month DESC, ss.created_at DESC, ss.id DESC"
                "   LIMIT 1) s ON true"
                " WHERE st.status = 'active'"
                " AND (CAST(:scope AS uuid[]) IS NULL OR st.branch_id = ANY(:scope))"
                " AND (CAST(:branch AS uuid) IS NULL OR st.branch_id = :branch)"
                " ORDER BY st.name, st.id"
            ),
            {"period": body.period, "scope": scope, "branch": body.branch_id},
        )
    ).all()
    created = regenerated = unchanged = skipped_paid = 0
    try:
        async with db.session.begin_nested():
            for c in candidates:
                existing = (
                    await db.session.execute(
                        text(
                            "SELECT p.id, p.basic_minor, p.allowances_minor,"
                            " p.deductions_minor,"
                            " EXISTS (SELECT 1 FROM salary_payments sp"
                            "   WHERE sp.payslip_id = p.id) AS has_payments"
                            " FROM payslips p"
                            " WHERE p.staff_id = :staff AND p.period = :period"
                            " AND p.voided_at IS NULL FOR UPDATE OF p"
                        ),
                        {"staff": c.staff_id, "period": body.period},
                    )
                ).first()
                same = existing is not None and (
                    existing.basic_minor,
                    existing.allowances_minor,
                    existing.deductions_minor,
                ) == (c.basic_minor, c.allowances_minor, c.deductions_minor)
                if same:
                    unchanged += 1
                    continue
                if existing is not None and existing.has_payments:
                    skipped_paid += 1  # money moved: the slip is immutable
                    continue
                if existing is not None:
                    await db.session.execute(
                        text(
                            "UPDATE payslips SET voided_at = now(), voided_by = :uid,"
                            " void_reason = 'regenerated after a structure change'"
                            " WHERE id = :id"
                        ),
                        {"uid": access.user_id, "id": existing.id},
                    )
                    regenerated += 1
                else:
                    created += 1
                await db.session.execute(
                    text(
                        "INSERT INTO payslips (staff_id, branch_id, structure_id, period,"
                        " basic_minor, allowances_minor, deductions_minor, net_minor)"
                        " VALUES (:staff, :branch, :structure, :period,"
                        " :basic, :allow, :deduct, :net)"
                    ),
                    {
                        "staff": c.staff_id,
                        "branch": c.branch_id,
                        "structure": c.structure_id,
                        "period": body.period,
                        "basic": c.basic_minor,
                        "allow": c.allowances_minor,
                        "deduct": c.deductions_minor,
                        "net": c.basic_minor + c.allowances_minor - c.deductions_minor,
                    },
                )
    except IntegrityError:
        raise conflict(
            "payroll for this month changed at the same time; run generate again"
        ) from None
    slips = await _payslips(db, scope=scope, period=body.period, branch_id=body.branch_id)
    return GenerateResult(
        period=body.period,
        created=created,
        regenerated=regenerated,
        unchanged=unchanged,
        skipped_paid=skipped_paid,
        payslips=slips,
    )


# ---- Salary payments (insert / reverse only) ----


class SalaryPaymentCreate(BaseModel):
    amount_minor: PositivePaisa
    method: Method
    paid_on: date
    reference: Annotated[str, Field(max_length=200), NoNul] | None = None
    # Made once per payment form; a retry with the same key returns the same row.
    idempotency_key: UUID | None = None

    @model_validator(mode="after")
    def _bank_reference(self) -> "SalaryPaymentCreate":
        if self.method == "bank" and not (self.reference or "").strip():
            raise ValueError("a bank payment needs a reference")
        return self


async def _slip_for_write(
    db: CurrentTenantDB, access: Access, key: str, payslip_id: UUID
) -> Payslip:
    found = await _payslips(db, scope=scope_ids(access, key), payslip_id=payslip_id)
    if not found:
        raise not_found("payslip")
    return found[0]


async def _seen_payment(db: CurrentTenantDB, key: UUID | None) -> Any | None:
    if key is None:
        return None
    return (
        await db.session.execute(
            text(
                "SELECT payslip_id, method, amount_minor, paid_on, reference"
                " FROM salary_payments WHERE idempotency_key = :k"
            ),
            {"k": key},
        )
    ).first()


def _check_seen(seen: Any, payslip_id: UUID, body: SalaryPaymentCreate) -> None:
    """A retry must be the same payment; the same key with different money is
    a conflict, never a silent success for the first amount."""
    if seen.payslip_id != payslip_id:
        raise conflict("this payment key was already used for another payslip")
    if (
        seen.method != body.method
        or seen.amount_minor != body.amount_minor
        or seen.paid_on != body.paid_on
        or seen.reference != ((body.reference or "").strip() or None)
    ):
        raise conflict("this payment key was already used for a different payment")


@router.post("/payslips/{payslip_id}/payments", status_code=201, operation_id="payrollPayPayslip")
async def pay_payslip(
    payslip_id: UUID,
    body: SalaryPaymentCreate,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> PayslipDetail:
    slip = await _slip_for_write(db, access, MANAGE, payslip_id)
    seen = await _seen_payment(db, body.idempotency_key)
    if seen is not None:
        _check_seen(seen, payslip_id, body)
        return await _detail(db, slip)  # retry of the same payment: no second row
    # Lock the slip so two payments at once cannot both pass the balance check
    # (the DB trigger re-checks under the same lock).
    locked = (
        await db.session.execute(
            text(
                "SELECT p.net_minor,"
                " coalesce((SELECT sum(amount_minor) FROM salary_payments"
                "   WHERE payslip_id = p.id), 0)::bigint AS paid"
                " FROM payslips p WHERE p.id = :id AND p.voided_at IS NULL FOR UPDATE OF p"
            ),
            {"id": payslip_id},
        )
    ).first()
    if locked is None:
        raise not_found("payslip")
    # Re-check the key under the lock: a twin request that committed while this
    # one waited is a retry to answer, not an overpay or a duplicate-key 409.
    seen = await _seen_payment(db, body.idempotency_key)
    if seen is not None:
        _check_seen(seen, payslip_id, body)
        fresh = await _payslips(db, scope=None, payslip_id=payslip_id)
        return await _detail(db, fresh[0])
    if body.amount_minor > locked.net_minor - locked.paid:
        raise conflict("payment is more than the payslip balance")
    try:
        async with db.session.begin_nested():
            await db.session.execute(
                text(
                    "INSERT INTO salary_payments (payslip_id, method, amount_minor, paid_on,"
                    " reference, idempotency_key)"
                    " VALUES (:slip, :method, :amount, :paid_on, :reference, :key)"
                ),
                {
                    "slip": payslip_id,
                    "method": body.method,
                    "amount": body.amount_minor,
                    "paid_on": body.paid_on,
                    "reference": (body.reference or "").strip() or None,
                    "key": body.idempotency_key,
                },
            )
    except IntegrityError:
        seen = await _seen_payment(db, body.idempotency_key)
        if seen is not None:
            _check_seen(seen, payslip_id, body)
            fresh = await _payslips(db, scope=None, payslip_id=payslip_id)
            return await _detail(db, fresh[0])
        raise conflict("this payment was already recorded") from None
    fresh = await _payslips(db, scope=None, payslip_id=payslip_id)
    return await _detail(db, fresh[0])


class SalaryPaymentReverse(BaseModel):
    reason: Reason
    paid_on: date | None = None  # default: today in the school timezone


@router.post("/payments/{payment_id}/reverse", operation_id="payrollReversePayment")
async def reverse_payment(
    payment_id: UUID,
    body: SalaryPaymentReverse,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(REVERSE)],
) -> PayslipDetail:
    row = (
        await db.session.execute(
            text(
                "SELECT sp.payslip_id, sp.method, sp.amount_minor, sp.reverses_payment_id,"
                " EXISTS (SELECT 1 FROM salary_payments r"
                "   WHERE r.reverses_payment_id = sp.id) AS already_reversed"
                " FROM salary_payments sp JOIN payslips p ON p.id = sp.payslip_id"
                " WHERE sp.id = :id"
                " AND (CAST(:scope AS uuid[]) IS NULL OR p.branch_id = ANY(:scope))"
            ),
            {"id": payment_id, "scope": scope_ids(access, REVERSE)},
        )
    ).first()
    if row is None:
        raise not_found("salary payment")
    if row.reverses_payment_id is not None:
        raise conflict("a reversal cannot be reversed; pay the amount again instead")
    if row.already_reversed:
        raise conflict("this payment is already reversed") from None
    paid_on = body.paid_on or await school_today(db.session)
    try:
        async with db.session.begin_nested():
            await db.session.execute(
                text(
                    "INSERT INTO salary_payments (payslip_id, method, amount_minor, paid_on,"
                    " reverses_payment_id, reason)"
                    " VALUES (:slip, :method, :amount, :paid_on, :reverses, :reason)"
                ),
                {
                    "slip": row.payslip_id,
                    "method": row.method,
                    "amount": -row.amount_minor,
                    "paid_on": paid_on,
                    "reverses": payment_id,
                    "reason": body.reason,
                },
            )
    except IntegrityError:
        raise conflict("this payment is already reversed") from None
    fresh = await _payslips(db, scope=None, payslip_id=row.payslip_id)
    return await _detail(db, fresh[0])


# ---- Own payslips (linked staff login only) ----


@router.get("/my-payslips", operation_id="payrollMyPayslips")
async def my_payslips(
    db: CurrentTenantDB, own: Annotated[OwnStaff, Depends(require_staff)]
) -> list[Payslip]:
    return await _payslips(db, scope=None, staff_id=own.staff_id)


@router.get("/my-payslips/{payslip_id}", operation_id="payrollMyPayslip")
async def my_payslip(
    payslip_id: UUID,
    db: CurrentTenantDB,
    own: Annotated[OwnStaff, Depends(require_staff)],
) -> PayslipDetail:
    found = await _payslips(db, scope=None, staff_id=own.staff_id, payslip_id=payslip_id)
    if not found:  # someone else's slip is simply not found
        raise not_found("payslip")
    return await _detail(db, found[0])


# ---- Monthly summary / P&L ----


class ExpenseCategoryTotal(BaseModel):
    category_id: UUID
    category_name: str
    approved_minor: int


class PayrollSummary(BaseModel):
    period: str
    # Fee collections received in the month, net of reversals. Null when the
    # fees module is off or the caller has no fees.view (dashboard pattern).
    income_minor: int | None
    expenses_approved_minor: int
    expenses_pending_minor: int
    expenses_pending_count: int
    salaries_due_minor: int  # live payslips for the month
    salaries_paid_minor: int  # salary payments dated in the month, net of reversals
    salaries_balance_minor: int  # due minus everything paid against the month's slips
    net_minor: int | None  # income - approved expenses - salaries paid
    expenses_by_category: list[ExpenseCategoryTotal]


@router.get("/summary", operation_id="payrollSummary")
async def summary(
    db: CurrentTenantDB,
    access: Annotated[Access, guard(VIEW)],
    period: Annotated[Period, Query()],
    branch_id: UUID | None = None,
) -> PayrollSummary:
    if branch_id is not None and not branch_in_scope(access, VIEW, branch_id):
        raise not_found("branch")
    start, end = month_bounds(period)
    scope = scope_ids(access, VIEW)
    params: dict[str, Any] = {"scope": scope, "branch": branch_id, "start": start, "end": end}
    row = (
        await db.session.execute(
            text(
                "SELECT"
                " (SELECT coalesce(sum(amount_minor), 0)::bigint FROM expenses"
                "   WHERE status = 'approved' AND expense_date >= :start"
                "   AND expense_date < :end"
                "   AND (CAST(:scope AS uuid[]) IS NULL OR branch_id = ANY(:scope))"
                "   AND (CAST(:branch AS uuid) IS NULL OR branch_id = :branch))"
                "   AS expenses_approved,"
                " (SELECT coalesce(sum(amount_minor), 0)::bigint FROM expenses"
                "   WHERE status = 'pending' AND expense_date >= :start"
                "   AND expense_date < :end"
                "   AND (CAST(:scope AS uuid[]) IS NULL OR branch_id = ANY(:scope))"
                "   AND (CAST(:branch AS uuid) IS NULL OR branch_id = :branch))"
                "   AS expenses_pending,"
                " (SELECT count(*) FROM expenses"
                "   WHERE status = 'pending' AND expense_date >= :start"
                "   AND expense_date < :end"
                "   AND (CAST(:scope AS uuid[]) IS NULL OR branch_id = ANY(:scope))"
                "   AND (CAST(:branch AS uuid) IS NULL OR branch_id = :branch))"
                "   AS pending_count,"
                " (SELECT coalesce(sum(net_minor), 0)::bigint FROM payslips"
                "   WHERE period = :period AND voided_at IS NULL"
                "   AND (CAST(:scope AS uuid[]) IS NULL OR branch_id = ANY(:scope))"
                "   AND (CAST(:branch AS uuid) IS NULL OR branch_id = :branch))"
                "   AS salaries_due,"
                " (SELECT coalesce(sum(sp.amount_minor), 0)::bigint"
                "   FROM salary_payments sp JOIN payslips p ON p.id = sp.payslip_id"
                "   WHERE sp.paid_on >= :start AND sp.paid_on < :end"
                "   AND (CAST(:scope AS uuid[]) IS NULL OR p.branch_id = ANY(:scope))"
                "   AND (CAST(:branch AS uuid) IS NULL OR p.branch_id = :branch))"
                "   AS salaries_paid,"
                " (SELECT coalesce(sum(sp.amount_minor), 0)::bigint"
                "   FROM salary_payments sp JOIN payslips p ON p.id = sp.payslip_id"
                "   WHERE p.period = :period AND p.voided_at IS NULL"
                "   AND (CAST(:scope AS uuid[]) IS NULL OR p.branch_id = ANY(:scope))"
                "   AND (CAST(:branch AS uuid) IS NULL OR p.branch_id = :branch))"
                "   AS paid_against_due"
            ),
            {**params, "period": period},
        )
    ).one()
    categories = (
        await db.session.execute(
            text(
                "SELECT c.id AS category_id, c.name AS category_name,"
                " sum(e.amount_minor)::bigint AS approved_minor"
                " FROM expenses e JOIN expense_categories c ON c.id = e.category_id"
                " WHERE e.status = 'approved' AND e.expense_date >= :start"
                " AND e.expense_date < :end"
                " AND (CAST(:scope AS uuid[]) IS NULL OR e.branch_id = ANY(:scope))"
                " AND (CAST(:branch AS uuid) IS NULL OR e.branch_id = :branch)"
                " GROUP BY c.id, c.name ORDER BY approved_minor DESC, c.name"
            ),
            params,
        )
    ).all()

    income: int | None = None
    fees_on = (
        await db.session.execute(
            text("SELECT enabled FROM tenant_modules WHERE module_key = 'fees'")
        )
    ).scalar_one_or_none()
    if fees_on and access.has("fees.view"):
        # Income covers only branches the caller may see under BOTH payroll
        # and fees: payroll branch A + fees everywhere must not pull every
        # branch's collections into branch A's P&L (and vice versa).
        fee_scope = intersect_scopes(scope, scope_ids(access, "fees.view"))
        if fee_scope != [] and (branch_id is None or fee_scope is None or branch_id in fee_scope):
            income = int(
                (
                    await db.session.execute(
                        text(
                            "SELECT coalesce(sum(p.amount_minor), 0)::bigint"
                            " FROM payments p JOIN students st ON st.id = p.student_id"
                            " JOIN tenants t ON t.id = p.tenant_id"
                            " WHERE (p.received_at AT TIME ZONE t.timezone)::date >= :start"
                            " AND (p.received_at AT TIME ZONE t.timezone)::date < :end"
                            " AND (CAST(:scope AS uuid[]) IS NULL"
                            "      OR st.branch_id = ANY(:scope))"
                            " AND (CAST(:branch AS uuid) IS NULL"
                            "      OR st.branch_id = :branch)"
                        ),
                        {"scope": fee_scope, "branch": branch_id, "start": start, "end": end},
                    )
                ).scalar_one()
            )
    net = None if income is None else income - int(row.expenses_approved) - int(row.salaries_paid)
    return PayrollSummary(
        period=period,
        income_minor=income,
        expenses_approved_minor=int(row.expenses_approved),
        expenses_pending_minor=int(row.expenses_pending),
        expenses_pending_count=int(row.pending_count),
        salaries_due_minor=int(row.salaries_due),
        salaries_paid_minor=int(row.salaries_paid),
        salaries_balance_minor=int(row.salaries_due) - int(row.paid_against_due),
        net_minor=net,
        expenses_by_category=[ExpenseCategoryTotal.model_validate(c._asdict()) for c in categories],
    )
