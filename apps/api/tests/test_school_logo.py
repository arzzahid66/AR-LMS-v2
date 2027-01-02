"""School logo/monogram: upload validation, SVG safety, serving, isolation, audit."""

import io

import httpx
import pytest
from PIL import Image
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.logo import LogoError, icon_png, initials, is_versioned, monogram_png, process_logo
from tests.conftest import TEST_USER_ID, School, set_context
from tests.test_attendance_api import _h, _user

pytestmark = pytest.mark.anyio


def _png(
    width: int = 800, height: int = 400, color: tuple[int, ...] = (124, 58, 237, 255)
) -> bytes:
    out = io.BytesIO()
    Image.new("RGBA", (width, height), color).save(out, "PNG")
    return out.getvalue()


def _jpeg() -> bytes:
    out = io.BytesIO()
    Image.new("RGB", (64, 64), (10, 20, 30)).save(out, "JPEG")
    return out.getvalue()


SVG_OK = (
    b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">'
    b'<rect width="100" height="100" fill="#7C3AED"/></svg>'
)


# ---- pure validation ---------------------------------------------------------------------------


def test_raster_is_sniffed_resized_and_reencoded() -> None:
    logo = process_logo(_png())
    assert (logo.content_type, logo.width, logo.height) == ("image/png", 512, 256)
    assert process_logo(_jpeg()).content_type == "image/jpeg"
    webp = io.BytesIO()
    Image.new("RGB", (40, 40)).save(webp, "WEBP")
    assert process_logo(webp.getvalue()).content_type == "image/webp"
    for bad in (b"", b"not an image", b"GIF89a" + b"\x00" * 40, _png()[:40]):
        with pytest.raises(LogoError):
            process_logo(bad)
    with pytest.raises(LogoError):  # too small / too large a side
        process_logo(_png(8, 8))
    with pytest.raises(LogoError):
        process_logo(b"\x89PNG\r\n\x1a\n" + b"\x00" * (512 * 1024))


def test_svg_sanitised_or_refused() -> None:
    logo = process_logo(
        b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" onload="alert(1)">'
        b'<rect width="100" height="100" fill="#123456" onclick="x()"/></svg>'
    )
    assert logo.content_type == "image/svg+xml" and (logo.width, logo.height) == (100, 100)
    assert b"onload" not in logo.data and b"onclick" not in logo.data
    for bad in (
        b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9">'
        b"<script>alert(1)</script></svg>",
        b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9">'
        b'<foreignObject><body xmlns="http://www.w3.org/1999/xhtml">x</body></foreignObject></svg>',
        b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9">'
        b'<image href="https://evil.example/x.png"/></svg>',
        b'<!DOCTYPE svg [<!ENTITY x "y">]><svg xmlns="http://www.w3.org/2000/svg"/>',
        b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9">'
        b"<style>@import 'https://evil.example/x.css';</style></svg>",
    ):
        with pytest.raises(LogoError):
            process_logo(bad)
    # internal paint reference survives
    ok = process_logo(
        b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><defs>'
        b'<linearGradient id="g"><stop offset="0" stop-color="#fff"/></linearGradient></defs>'
        b'<rect width="100" height="100" fill="url(#g)"/></svg>'
    )
    assert b"url(#g)" in ok.data


def test_monogram_and_icons_are_pngs() -> None:
    assert initials("Al-Noor School") == "AN"
    assert initials("city grammar") == "CG"
    assert initials("") == "S"
    for size in (96, 192, 512):
        png = monogram_png("Al-Noor", "#1E40AF", "#3B82F6", "#ffffff", size)
        with Image.open(io.BytesIO(png)) as image:
            assert image.format == "PNG" and image.size == (size, size)
    logo = process_logo(_png(200, 200))
    with Image.open(
        io.BytesIO(icon_png(logo, "Al-Noor", "#1E40AF", "#3B82F6", "#ffffff", 192))
    ) as i:
        assert i.size == (192, 192)
    svg = process_logo(SVG_OK)  # no rasteriser: monogram PNG, SVG stays any-size icon
    assert icon_png(svg, "Al-Noor", "#1E40AF", "#3B82F6", "#ffffff", 192) == monogram_png(
        "Al-Noor", "#1E40AF", "#3B82F6", "#ffffff", 192
    )


# ---- API ----------------------------------------------------------------------------------------


async def test_upload_serve_replace_remove_and_isolation(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
) -> None:
    a, b = two_schools
    url = "/api/v1/tenant/branding/logo"
    r = await client.put(url, headers={**a.headers(), "Content-Type": "image/png"}, content=_png())
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["has_logo"] is True and body["logo_content_type"] == "image/png"
    assert body["logo_url"].startswith("/branding/logo?v=")

    # Public shell + bytes: only this school's logo, cache + anti-sniff headers.
    shell = (await client.get("/api/v1/tenant", headers={"Host": a.host})).json()
    assert shell["logo_url"] == body["logo_url"] and shell["logo_content_type"] == "image/png"
    version = shell["logo_url"].split("v=", 1)[1]
    got = await client.get(f"/api/v1/tenant/logo?v={version}", headers={"Host": a.host})
    assert got.status_code == 200 and got.headers["content-type"] == "image/png"
    assert "immutable" in got.headers["cache-control"]
    assert got.headers["x-content-type-options"] == "nosniff"
    assert "sandbox" in got.headers["content-security-policy"]
    etag = got.headers["etag"]
    again = await client.get("/api/v1/tenant/logo", headers={"Host": a.host, "If-None-Match": etag})
    assert again.status_code == 304
    # School B never sees A's logo; its icon is its own monogram.
    assert (await client.get("/api/v1/tenant/logo", headers={"Host": b.host})).status_code == 404
    icon_b = await client.get("/api/v1/tenant/logo/icon/192", headers={"Host": b.host})
    assert icon_b.status_code == 200 and icon_b.headers["content-type"] == "image/png"
    assert (
        await client.get("/api/v1/tenant/logo/icon/123", headers={"Host": a.host})
    ).status_code == 404

    # Replace with SVG, then remove: monogram fallback state returns.
    r = await client.put(url, headers=a.headers(), content=SVG_OK)
    assert r.json()["logo_content_type"] == "image/svg+xml"
    r = await client.delete(url, headers=a.headers())
    assert r.json()["has_logo"] is False and r.json()["logo_url"] is None
    assert (await client.get("/api/v1/tenant/logo", headers={"Host": a.host})).status_code == 404

    # Audit history carries metadata only, never the bytes.
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        rows = (
            await conn.execute(
                text(
                    "SELECT action, after FROM audit_log WHERE table_name = 'tenant_logo'"
                    " ORDER BY at"
                )
            )
        ).all()
    assert [row.action for row in rows] == ["INSERT", "UPDATE", "DELETE"]
    assert rows[0].after["content_type"] == "image/png" and "data" not in rows[0].after


async def test_upload_needs_settings_manage_and_valid_file(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
) -> None:
    a, _ = two_schools
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        teacher = await _user(conn, "teacher", a.branch_ids[0])
        branch_principal = await _user(conn, "principal", a.branch_ids[0])
    for uid in (teacher, branch_principal):  # settings is school-wide
        r = await client.put("/api/v1/tenant/branding/logo", headers=_h(a, uid), content=_png())
        assert r.status_code == 403, r.text
        r = await client.delete("/api/v1/tenant/branding/logo", headers=_h(a, uid))
        assert r.status_code == 403
    # Declared type is not trusted: HTML bytes named as PNG are refused.
    r = await client.put(
        "/api/v1/tenant/branding/logo",
        headers={**a.headers(), "Content-Type": "image/png"},
        content=b"<html><script>alert(1)</script></html>",
    )
    assert r.status_code == 422
    r = await client.put(
        "/api/v1/tenant/branding/logo",
        headers=a.headers(),
        content=b"\x89PNG\r\n\x1a\n" + b"\x00" * (512 * 1024),
    )
    assert r.status_code == 413
    r = await client.put(
        "/api/v1/tenant/branding/logo",
        headers=a.headers(),
        content=b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9">'
        b"<script>alert(1)</script></svg>",
    )
    assert r.status_code == 422


def test_circle_icon_has_transparent_corners_and_filled_disc() -> None:
    logo = process_logo(_png(200, 200))
    circle = Image.open(
        io.BytesIO(icon_png(logo, "Fatima", "#47BB3E", "#2563EB", "#ffffff", 192, "circle"))
    ).convert("RGBA")
    assert circle.getpixel((2, 2))[3] == 0  # corner clear: square frame shows a disc
    assert circle.getpixel((96, 4))[3] > 200  # disc reaches the top edge
    maskable = Image.open(
        io.BytesIO(icon_png(logo, "Fatima", "#47BB3E", "#2563EB", "#ffffff", 192, "maskable"))
    ).convert("RGBA")
    assert maskable.getpixel((2, 2))[3] == 255  # full bleed for launcher crop
    mono = Image.open(
        io.BytesIO(monogram_png("Fatima", "#47BB3E", "#2563EB", "#ffffff", 192, "circle"))
    ).convert("RGBA")
    assert mono.getpixel((2, 2))[3] == 0


def test_design_version_v_is_not_immutable() -> None:
    etag = "a" * 64
    assert not is_versioned("3", etag)  # icon design version, not a hash
    assert not is_versioned(None, etag)
    assert not is_versioned("b" * 16, etag)
    assert is_versioned(etag[:16], etag)  # logo_url() hash prefix
