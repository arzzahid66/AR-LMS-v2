"""Expenses: categories, entries and the approval workflow.

An expense is entered pending (payroll.manage, branch scope), then approved
or rejected with a reason by a payroll.approve holder in that branch; only
approved expenses count in the P&L. Cancelling is a status change with a
reason, never a delete and never an amount edit: a pending entry is cancelled
by payroll.manage, an approved one (money already counted) only by
payroll.reverse. Rejected/cancelled entries are terminal; a corrected entry
is a new row. Categories are school-wide (branch_id NULL, needs an
all-branches manage grant to create/edit) or one branch's, and are
deactivated rather than deleted.

Gated by module `payroll` (router mount) and flag `salaries_expenses` (here).
"""

from datetime import date, datetime
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from app.core.csvfile import NO_STORE
from app.core.flags import require_flag
from app.core.rbac import DENIED, Access, branch_in_scope, guard, load_access, not_found
from app.core.tenancy import CurrentTenantDB
from app.modules.payroll.common import (
    APPROVE,
    ERRORS,
    FLAG,
    MANAGE,
    REVERSE,
    VIEW,
    Name,
    Note,
    Period,
    PositivePaisa,
    Reason,
    conflict,
    month_bounds,
    scope_ids,
)

ExpenseStatus = Literal["pending", "approved", "rejected", "cancelled"]


async def _no_store(response: Response) -> None:
    response.headers.update(NO_STORE)


router = APIRouter(
    tags=["payroll"],
    responses=ERRORS,
    dependencies=[Depends(require_flag(FLAG)), Depends(_no_store)],
)


# ---- Categories ----


class ExpenseCategoryCreate(BaseModel):
    name: Name
    branch_id: UUID | None = None  # None = every branch


class ExpenseCategoryUpdate(BaseModel):
    name: Name | None = None
    is_active: bool | None = None


class ExpenseCategory(BaseModel):
    id: UUID
    branch_id: UUID | None
    name: str
    is_active: bool
    created_at: datetime


_CATEGORY_SELECT = "SELECT id, branch_id, name, is_active, created_at FROM expense_categories"


async def _category(db: CurrentTenantDB, category_id: UUID) -> ExpenseCategory | None:
    row = (
        await db.session.execute(
            text(_CATEGORY_SELECT + " WHERE id = :id"),
            {"id": category_id},
        )
    ).first()
    return ExpenseCategory.model_validate(row._asdict()) if row else None


async def _require_branch(db: CurrentTenantDB, branch_id: UUID) -> None:
    """A branch id inside an all-branches scope can still be invented: answer
    404 here instead of letting the INSERT die on its foreign key (500)."""
    found = (
        await db.session.execute(text("SELECT 1 FROM branches WHERE id = :id"), {"id": branch_id})
    ).first()
    if found is None:
        raise not_found("branch")


def _check_category_write(access: Access, branch_id: UUID | None) -> None:
    if branch_id is None:
        if not access.has_global(MANAGE):
            raise HTTPException(
                status_code=403,
                detail="a category for every branch needs an all-branches manager",
            )
    elif not branch_in_scope(access, MANAGE, branch_id):
        raise not_found("branch")


@router.get("/expense-categories", operation_id="payrollListExpenseCategories")
async def list_categories(
    db: CurrentTenantDB,
    access: Annotated[Access, guard(VIEW)],
    include_inactive: bool = False,
) -> list[ExpenseCategory]:
    rows = (
        await db.session.execute(
            text(
                _CATEGORY_SELECT + " WHERE (branch_id IS NULL"
                "   OR CAST(:scope AS uuid[]) IS NULL OR branch_id = ANY(:scope))"
                " AND (:all OR is_active)"
                " ORDER BY name, id"
            ),
            {"scope": scope_ids(access, VIEW), "all": include_inactive},
        )
    ).all()
    return [ExpenseCategory.model_validate(r._asdict()) for r in rows]


@router.post("/expense-categories", status_code=201, operation_id="payrollCreateExpenseCategory")
async def create_category(
    body: ExpenseCategoryCreate,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> ExpenseCategory:
    _check_category_write(access, body.branch_id)
    if body.branch_id is not None:
        await _require_branch(db, body.branch_id)
    try:
        async with db.session.begin_nested():
            row = (
                await db.session.execute(
                    text(
                        "INSERT INTO expense_categories (branch_id, name)"
                        " VALUES (:branch, :name) RETURNING id"
                    ),
                    {"branch": body.branch_id, "name": body.name},
                )
            ).one()
    except IntegrityError:
        raise conflict("a category with this name already exists here") from None
    created = await _category(db, row.id)
    if created is None:  # unreachable: just inserted in this transaction
        raise not_found("expense category")
    return created


@router.patch("/expense-categories/{category_id}", operation_id="payrollUpdateExpenseCategory")
async def update_category(
    category_id: UUID,
    body: ExpenseCategoryUpdate,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> ExpenseCategory:
    current = await _category(db, category_id)
    if current is None:
        raise not_found("expense category")
    _check_category_write(access, current.branch_id)
    changes = body.model_dump(exclude_unset=True, exclude_none=True)
    if changes:
        try:
            async with db.session.begin_nested():
                await db.session.execute(
                    text(
                        "UPDATE expense_categories"
                        " SET name = coalesce(:name, name),"
                        " is_active = coalesce(:active, is_active)"
                        " WHERE id = :id"
                    ),
                    {
                        "name": changes.get("name"),
                        "active": changes.get("is_active"),
                        "id": category_id,
                    },
                )
        except IntegrityError:
            raise conflict("a category with this name already exists here") from None
    updated = await _category(db, category_id)
    if updated is None:
        raise not_found("expense category")
    return updated


# ---- Expenses ----


class ExpenseCreate(BaseModel):
    branch_id: UUID
    category_id: UUID
    amount_minor: PositivePaisa
    expense_date: date
    note: Note | None = None


class Expense(BaseModel):
    id: UUID
    branch_id: UUID
    category_id: UUID
    category_name: str
    amount_minor: int
    expense_date: date
    note: str | None
    status: ExpenseStatus
    decision_reason: str | None
    cancel_reason: str | None
    created_at: datetime
    decided_at: datetime | None
    cancelled_at: datetime | None


_EXPENSE_SELECT = (
    "SELECT "
    "e.id, e.branch_id, e.category_id, c.name AS category_name, e.amount_minor,"
    " e.expense_date, e.note, e.status, e.decision_reason, e.cancel_reason,"
    " e.created_at, e.decided_at, e.cancelled_at"
)
_EXPENSE_SELECT += " FROM expenses e JOIN expense_categories c ON c.id = e.category_id"


async def _expense(db: CurrentTenantDB, access: Access, key: str, expense_id: UUID) -> Expense:
    row = (
        await db.session.execute(
            text(
                _EXPENSE_SELECT + " WHERE e.id = :id"
                " AND (CAST(:scope AS uuid[]) IS NULL OR e.branch_id = ANY(:scope))"
            ),
            {"id": expense_id, "scope": scope_ids(access, key)},
        )
    ).first()
    if row is None:
        raise not_found("expense")
    return Expense.model_validate(row._asdict())


@router.get("/expenses", operation_id="payrollListExpenses")
async def list_expenses(
    db: CurrentTenantDB,
    access: Annotated[Access, guard(VIEW)],
    period: Annotated[Period | None, Query()] = None,
    status: ExpenseStatus | None = None,
    branch_id: UUID | None = None,
    category_id: UUID | None = None,
) -> list[Expense]:
    if branch_id is not None and not branch_in_scope(access, VIEW, branch_id):
        raise not_found("branch")
    start, end = month_bounds(period) if period else (None, None)
    rows = (
        await db.session.execute(
            text(
                _EXPENSE_SELECT
                + " WHERE (CAST(:scope AS uuid[]) IS NULL OR e.branch_id = ANY(:scope))"
                " AND (CAST(:start AS date) IS NULL"
                "      OR (e.expense_date >= :start AND e.expense_date < :end))"
                " AND (CAST(:status AS text) IS NULL OR e.status = :status)"
                " AND (CAST(:branch AS uuid) IS NULL OR e.branch_id = :branch)"
                " AND (CAST(:category AS uuid) IS NULL OR e.category_id = :category)"
                " ORDER BY e.expense_date DESC, e.created_at DESC, e.id"
            ),
            {
                "scope": scope_ids(access, VIEW),
                "start": start,
                "end": end,
                "status": status,
                "branch": branch_id,
                "category": category_id,
            },
        )
    ).all()
    return [Expense.model_validate(r._asdict()) for r in rows]


@router.post("/expenses", status_code=201, operation_id="payrollCreateExpense")
async def create_expense(
    body: ExpenseCreate,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> Expense:
    if not branch_in_scope(access, MANAGE, body.branch_id):
        raise not_found("branch")
    await _require_branch(db, body.branch_id)
    category = await _category(db, body.category_id)
    if category is None:
        raise not_found("expense category")
    if not category.is_active:
        raise HTTPException(status_code=422, detail="this category is switched off")
    if category.branch_id is not None and category.branch_id != body.branch_id:
        raise HTTPException(status_code=422, detail="this category belongs to another branch")
    row = (
        await db.session.execute(
            text(
                "INSERT INTO expenses (branch_id, category_id, amount_minor, expense_date, note)"
                " VALUES (:branch, :category, :amount, :date, :note) RETURNING id"
            ),
            {
                "branch": body.branch_id,
                "category": body.category_id,
                "amount": body.amount_minor,
                "date": body.expense_date,
                "note": body.note,
            },
        )
    ).one()
    return await _expense(db, access, MANAGE, row.id)


class ExpenseDecision(BaseModel):
    reason: Reason | None = None  # required to reject, optional to approve


class ExpenseCancel(BaseModel):
    reason: Reason


async def _decide(
    db: CurrentTenantDB,
    access: Access,
    expense_id: UUID,
    status: Literal["approved", "rejected"],
    reason: str | None,
) -> Expense:
    current = await _expense(db, access, APPROVE, expense_id)
    if current.status != "pending":
        raise conflict(f"this expense is already {current.status}")
    updated = (
        await db.session.execute(
            text(
                "UPDATE expenses SET status = :status, decided_by = :uid,"
                " decided_at = now(), decision_reason = :reason"
                " WHERE id = :id AND status = 'pending' RETURNING id"
            ),
            {"status": status, "uid": access.user_id, "reason": reason, "id": expense_id},
        )
    ).first()
    if updated is None:
        # A twin decision/cancel committed first: this call decided nothing,
        # so it must not answer as if its own decision landed.
        fresh = await _expense(db, access, APPROVE, expense_id)
        raise conflict(f"this expense is already {fresh.status}")
    return await _expense(db, access, APPROVE, expense_id)


@router.post("/expenses/{expense_id}/approve", operation_id="payrollApproveExpense")
async def approve_expense(
    expense_id: UUID,
    body: ExpenseDecision,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(APPROVE)],
) -> Expense:
    return await _decide(db, access, expense_id, "approved", body.reason)


@router.post("/expenses/{expense_id}/reject", operation_id="payrollRejectExpense")
async def reject_expense(
    expense_id: UUID,
    body: ExpenseDecision,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(APPROVE)],
) -> Expense:
    if not body.reason:
        raise HTTPException(status_code=422, detail="rejecting an expense needs a reason")
    return await _decide(db, access, expense_id, "rejected", body.reason)


async def require_canceller(db: CurrentTenantDB) -> Access:
    """Any-of guard for cancel: payroll.manage (pending) or payroll.reverse
    (approved). Which one the expense needs is checked against its status and
    branch below; a reverse-only holder is a real persona (the web shows them
    the button), so manage must not be required up front."""
    if db.user_id is None:  # unreachable: CurrentTenantDB always authenticates
        raise HTTPException(status_code=401, detail="not authenticated")
    access = await load_access(db.session, db.user_id)
    if not (access.has(MANAGE) or access.has(REVERSE)):
        raise HTTPException(status_code=403, detail=DENIED)
    return access


require_canceller.permission = MANAGE  # type: ignore[attr-defined]  # route-coverage test


@router.post("/expenses/{expense_id}/cancel", operation_id="payrollCancelExpense")
async def cancel_expense(
    expense_id: UUID,
    body: ExpenseCancel,
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_canceller)],
) -> Expense:
    row = (
        await db.session.execute(text(_EXPENSE_SELECT + " WHERE e.id = :id"), {"id": expense_id})
    ).first()
    if row is None:
        raise not_found("expense")
    current = Expense.model_validate(row._asdict())
    manage_ok = branch_in_scope(access, MANAGE, current.branch_id)
    reverse_ok = branch_in_scope(access, REVERSE, current.branch_id)
    if not (manage_ok or reverse_ok):
        raise not_found("expense")  # outside both scopes: not found, not forbidden
    if current.status not in ("pending", "approved"):
        raise conflict(f"this expense is already {current.status}")
    if current.status == "pending" and not manage_ok:
        raise HTTPException(
            status_code=403, detail="cancelling a pending expense needs payroll.manage"
        )
    if current.status == "approved" and not reverse_ok:
        # Cancelling approved money out of the P&L is a reversal, not an edit.
        raise HTTPException(
            status_code=403, detail="cancelling an approved expense needs payroll.reverse"
        )
    updated = (
        await db.session.execute(
            text(
                "UPDATE expenses SET status = 'cancelled', cancelled_by = :uid,"
                " cancelled_at = now(), cancel_reason = :reason"
                " WHERE id = :id AND status = :was RETURNING id"
            ),
            {
                "uid": access.user_id,
                "reason": body.reason,
                "id": expense_id,
                "was": current.status,
            },
        )
    ).first()
    if updated is None:
        fresh = await _expense(db, access, MANAGE if manage_ok else REVERSE, expense_id)
        raise conflict(f"this expense is already {fresh.status}")
    return await _expense(db, access, MANAGE if manage_ok else REVERSE, expense_id)
