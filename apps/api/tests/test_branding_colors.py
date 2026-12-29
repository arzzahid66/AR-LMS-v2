"""White-label brand colours: school settings endpoint, defaults, tenant isolation."""

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncEngine

from tests.conftest import TEST_USER_ID, School, set_context
from tests.test_attendance_api import _h, _user

pytestmark = pytest.mark.anyio

DEFAULTS = {
    "gradient_color": "#3B82F6",
    "background_color": "#EFF6FF",
    "success_color": "#10B981",
    "warning_color": "#F59E0B",
    "default_locale": "en",
}


async def test_school_edits_own_colors_only(
    client: httpx.AsyncClient, two_schools: tuple[School, School]
) -> None:
    a, b = two_schools
    # Fixture schools set primary #123456 and never touched the rest: platform defaults.
    got = await client.get("/api/v1/tenant/branding", headers=a.headers())
    assert got.status_code == 200, got.text
    assert got.json() == {
        "primary_color": "#123456",
        **DEFAULTS,
        "logo_url": None,
        "has_logo": False,
        "logo_content_type": None,
        "background_url": None,
        "has_background": False,
        "background_on_login": False,
        "background_on_app": False,
    }

    r = await client.patch(
        "/api/v1/tenant/branding",
        headers=a.headers(),
        json={"primary_color": "#7C3AED", "success_color": "#059669"},
    )
    assert r.status_code == 200, r.text
    assert r.json() == {
        "primary_color": "#7C3AED",
        **DEFAULTS,
        "success_color": "#059669",
        "logo_url": None,
        "has_logo": False,
        "logo_content_type": None,
        "background_url": None,
        "has_background": False,
        "background_on_login": False,
        "background_on_app": False,
    }
    # The public shell payload carries all five, and school B is untouched.
    shell_a = (await client.get("/api/v1/tenant", headers={"Host": a.host})).json()
    shell_b = (await client.get("/api/v1/tenant", headers={"Host": b.host})).json()
    assert shell_a["primary_color"] == "#7C3AED" and shell_a["success_color"] == "#059669"
    assert shell_a["gradient_color"] == DEFAULTS["gradient_color"]
    assert shell_b["primary_color"] == "#123456" and shell_b["success_color"] == "#10B981"
    # An empty patch is a no-op read.
    again = await client.patch("/api/v1/tenant/branding", headers=a.headers(), json={})
    assert again.json() == r.json()


async def test_branding_colors_need_settings_and_hex(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
) -> None:
    a, _ = two_schools
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        teacher = await _user(conn, "teacher", a.branch_ids[0])
        # settings.manage at one branch only: settings is school-wide, so still refused.
        branch_principal = await _user(conn, "principal", a.branch_ids[0])
    for uid in (teacher, branch_principal):
        r = await client.patch(
            "/api/v1/tenant/branding", headers=_h(a, uid), json={"primary_color": "#000000"}
        )
        assert r.status_code == 403, r.text
    assert (await client.get("/api/v1/tenant/branding", headers=_h(a, teacher))).status_code == 403
    for bad in ("blue", "#12345", "#1234567", "123456", "#GGGGGG", ""):
        r = await client.patch(
            "/api/v1/tenant/branding", headers=a.headers(), json={"warning_color": bad}
        )
        assert r.status_code == 422, bad
