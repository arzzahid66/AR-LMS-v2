"""Shared by the shop endpoints: permissions, paisa/qty types, branch scope.

Money is whole paisa only (RULES R4.1): strict ints, never rounded floats.
Stock is whole units; a product's stock is always the sum of its insert-only
movements, never a stored counter that can drift.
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

FLAG = "school_shop"
VIEW = "shop.view"
MANAGE = "shop.manage"
REVERSE = "shop.reverse"

MAX_AMOUNT = 10**11  # Rs 1 billion in paisa; also keeps sums exact in JavaScript
MAX_QTY = 1_000_000


def _no_nul(value: str) -> str:
    if "\x00" in value:  # Postgres text cannot hold it: 422 here, not a 500
        raise ValueError("must not contain a NUL character")
    return value


NoNul = AfterValidator(_no_nul)
Paisa = Annotated[int, Field(strict=True, ge=0, le=MAX_AMOUNT)]
Qty = Annotated[int, Field(strict=True, ge=1, le=MAX_QTY)]
Threshold = Annotated[int, Field(strict=True, ge=0, le=MAX_QTY)]
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120), NoNul]
Sku = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=64), NoNul]
Category = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=60), NoNul
]
Reason = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500), NoNul
]
Note = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500), NoNul]

ERRORS: dict[int | str, dict[str, object]] = {
    403: {"model": ApiError, "description": "Permission denied or feature off"},
    404: {"model": ApiError, "description": "Not found (also outside your branches)"},
    409: {"model": ApiError, "description": "Conflict with stock or existing data"},
}


def conflict(detail: str) -> HTTPException:
    return HTTPException(status_code=409, detail=detail)


def scope_ids(access: Access, key: str) -> list[UUID] | None:
    """Branch ids where the user holds `key`; None = all branches."""
    ids = access.allowed_branch_ids(key)
    return None if ids is None else sorted(ids)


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
