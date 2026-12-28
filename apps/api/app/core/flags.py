"""Feature flags for the current school (RULES R9.4).

Stages: off -> false; pilot -> true only for listed schools; general -> true; retired -> true
(the feature is permanent; remove the flag from code later). The DB function
enabled_feature_flags() does the evaluation for the current tenant; fss_app can't read the
flag tables themselves. No cache: a stage change applies to the next request.
"""

from collections.abc import Awaitable, Callable

from fastapi import HTTPException
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession

from app.core.tenancy import CurrentTenantDB, PublicTenantDB


async def enabled_flags(session: AsyncSession | AsyncConnection) -> list[str]:
    rows = await session.execute(text("SELECT enabled_feature_flags()"))
    return list(rows.scalars())


async def is_enabled(session: AsyncSession | AsyncConnection, key: str) -> bool:
    return key in await enabled_flags(session)


def require_flag(key: str) -> Callable[[CurrentTenantDB], Awaitable[None]]:
    """Dependency: 403 unless the flag is on for the current school."""

    async def flag_guard(db: CurrentTenantDB) -> None:
        if not await is_enabled(db.session, key):
            raise HTTPException(status_code=403, detail="feature not enabled")

    flag_guard.flag_key = key  # type: ignore[attr-defined]  # lets tests find the guard
    return flag_guard


def require_flag_public(key: str) -> Callable[[PublicTenantDB], Awaitable[None]]:
    """`require_flag` for a public (no-login) route on the school's host,
    e.g. certificate QR verification. Same 403, no auth transaction."""

    async def flag_guard(db: PublicTenantDB) -> None:
        if not await is_enabled(db.session, key):
            raise HTTPException(status_code=403, detail="feature not enabled")

    flag_guard.flag_key = key  # type: ignore[attr-defined]  # lets tests find the guard
    return flag_guard
