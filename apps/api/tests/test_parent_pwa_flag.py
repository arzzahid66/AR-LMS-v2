"""M5 parent PWA: migration 0031 seeds the `parent_pwa` flag, off for everyone.

The flag is web-only (bottom nav, offline shell, branded install on top of
`parent_portal`); there is no new endpoint. It reaches the web through the existing
`feature_flags` list on the tenant payload, so that is what these tests pin: off hides
it from every school, pilot shows it to the chosen school only.
"""

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from tests.conftest import TEST_USER_ID, School, set_context

pytestmark = pytest.mark.anyio

KEY = "parent_pwa"


async def _flags(client: httpx.AsyncClient, school: School) -> list[str]:
    resp = await client.get("/api/v1/tenant", headers={"Host": school.host})
    assert resp.status_code == 200
    flags: list[str] = resp.json()["feature_flags"]
    return flags


async def test_flag_row_starts_off(owner_engine: AsyncEngine) -> None:
    async with owner_engine.begin() as conn:
        await set_context(conn, None, TEST_USER_ID)
        stage = (
            await conn.execute(text("SELECT stage FROM feature_flags WHERE key = :k"), {"k": KEY})
        ).scalar_one()  # the row comes from migration 0031
        pilots = (
            await conn.execute(
                text("SELECT count(*) FROM feature_flag_tenants WHERE flag_key = :k"),
                {"k": KEY},
            )
        ).scalar_one()
    assert stage == "off"
    assert pilots == 0


async def test_pilot_shows_flag_to_one_school_only(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
) -> None:
    """Off hides the flag everywhere; pilot exposes it to the chosen school only.

    The stage is saved and restored (mirror of the staff-profile flag test) so this
    still passes after the owner starts the pilot rollout in a shared database.
    """
    a, b = two_schools
    async with owner_engine.begin() as conn:
        await set_context(conn, None, TEST_USER_ID)
        before = (
            await conn.execute(text("SELECT stage FROM feature_flags WHERE key = :k"), {"k": KEY})
        ).scalar_one()
        await conn.execute(
            text("UPDATE feature_flags SET stage = 'off' WHERE key = :k"), {"k": KEY}
        )
    try:
        assert KEY not in await _flags(client, a)
        assert KEY not in await _flags(client, b)

        async with owner_engine.begin() as conn:
            await set_context(conn, None, TEST_USER_ID)
            await conn.execute(
                text("UPDATE feature_flags SET stage = 'pilot' WHERE key = :k"), {"k": KEY}
            )
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            await conn.execute(
                text(
                    "INSERT INTO feature_flag_tenants (tenant_id, flag_key)"
                    " VALUES (:t, :k) ON CONFLICT DO NOTHING"
                ),
                {"t": a.id, "k": KEY},
            )
        assert KEY in await _flags(client, a)
        assert KEY not in await _flags(client, b)
    finally:
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            await conn.execute(
                text("DELETE FROM feature_flag_tenants WHERE flag_key = :k"), {"k": KEY}
            )
        async with owner_engine.begin() as conn:
            await set_context(conn, None, TEST_USER_ID)
            await conn.execute(
                text("UPDATE feature_flags SET stage = :s WHERE key = :k"),
                {"s": before, "k": KEY},
            )
