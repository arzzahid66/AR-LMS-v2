"""Shared by the payroll endpoints: permissions, paisa types, branch scope.

Money is whole paisa only (RULES R4.1): strict ints, never rounded floats.
"""

from datetime import date
from typing import Annotated
from uuid import UUID

from fastapi import HTTPException
from pydantic import AfterValidator, Field, StringConstraints
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.rbac import Access
from app.core.schemas import ApiError

FLAG = "salaries_expenses"
VIEW = "payroll.view"
MANAGE = "payroll.manage"
APPROVE = "payroll.approve"
REVERSE = "payroll.reverse"

MAX_AMOUNT = 10**11  # Rs 1 billion in paisa; also keeps sums exact in JavaScript


def _no_nul(value: str) -> str:
    if "\x00" in value:  # Postgres text cannot hold it: 422 here, not a 500
        raise ValueError("must not contain a NUL character")
    return value


NoNul = AfterValidator(_no_nul)
Paisa = Annotated[int, Field(strict=True, ge=0, le=MAX_AMOUNT)]
PositivePaisa = Annotated[int, Field(strict=True, gt=0, le=MAX_AMOUNT)]
# Years a school can mean; also keeps month_bounds inside date range (9999-12
# has no next month to compute, and answered 500 before this cap).
Period = Annotated[str, StringConstraints(pattern=r"^(19|20|21)[0-9]{2}-(0[1-9]|1[0-2])$")]
Reason = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500), NoNul
]
Note = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500), NoNul]
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100), NoNul]

ERRORS: dict[int | str, dict[str, object]] = {
    403: {"model": ApiError, "description": "Permission denied or feature off"},
    404: {"model": ApiError, "description": "Not found (also outside your branches)"},
    409: {"model": ApiError, "description": "Conflict with the ledger or existing data"},
}


def conflict(detail: str) -> HTTPException:
    return HTTPException(status_code=409, detail=detail)


def scope_ids(access: Access, key: str) -> list[UUID] | None:
    """Branch ids where the user holds `key`; None = all branches."""
    ids = access.allowed_branch_ids(key)
    return None if ids is None else sorted(ids)


def intersect_scopes(a: list[UUID] | None, b: list[UUID] | None) -> list[UUID] | None:
    """Branches covered by both scopes (None = all): a figure that needs two
    permissions must never cover a branch only one of them reaches."""
    if a is None:
        return b
    if b is None:
        return a
    return sorted(set(a) & set(b))


def month_bounds(period: str) -> tuple[date, date]:
    """[first day, first day of next month) for a yyyy-mm period."""
    year, month = int(period[:4]), int(period[5:7])
    start = date(year, month, 1)
    end = date(year + (month == 12), month % 12 + 1, 1)
    return start, end


async def school_today(session: AsyncSession) -> date:
    today: date = (
        await session.execute(
            text(
                "SELECT (now() AT TIME ZONE timezone)::date FROM tenants"
                " WHERE id = nullif(current_setting('app.tenant_id', true), '')::uuid"
            )
        )
    ).scalar_one()
    return today
