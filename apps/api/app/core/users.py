"""User-account operations shared by auth and the modules that manage logins."""

from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession


async def revoke_refresh_tokens(s: AsyncSession, user_id: UUID) -> None:
    # replaced_at is cleared on every token, including ones rotation already
    # revoked: a reset/disable/theft revocation must also end the rotation
    # grace window, or a just-replaced token could resurrect the session.
    await s.execute(
        text(
            "UPDATE refresh_tokens"
            " SET revoked_at = coalesce(revoked_at, now()), replaced_at = NULL"
            " WHERE user_id = :uid AND (revoked_at IS NULL OR replaced_at IS NOT NULL)"
        ),
        {"uid": user_id},
    )
