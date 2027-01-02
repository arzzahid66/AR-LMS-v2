"""School background photo: validation, toggles, serving, isolation."""

import io

import httpx
import pytest
from PIL import Image
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.background import BackgroundError, process_background
from tests.conftest import School

pytestmark = pytest.mark.anyio


def _jpeg(width: int = 2400, height: int = 1200) -> bytes:
    out = io.BytesIO()
    Image.new("RGB", (width, height), (40, 90, 60)).save(out, "JPEG", quality=90)
    return out.getvalue()


def test_photo_compressed_and_validated() -> None:
    photo = process_background(_jpeg())
    assert photo.content_type == "image/webp"
    assert photo.width == 1920 and photo.height == 960
    assert len(photo.data) <= 1536 * 1024
    for bad in (b"", b"not an image", b"<svg xmlns='http://www.w3.org/2000/svg'/>"):
        with pytest.raises(BackgroundError):
            process_background(bad)
    # MPO (multi-frame JPEG from Facebook/phone downloads) is a JPEG: accept
    # frame 0. Owner bug 2026-12-29: his Fatima School photo was MPO and the
    # upload was rejected while the toggles saved, so nothing showed.
    mpo = io.BytesIO()
    Image.new("RGB", (2048, 1152), (70, 120, 80)).save(
        mpo, "MPO", save_all=True, append_images=[Image.new("RGB", (640, 360))]
    )
    assert process_background(mpo.getvalue()).width == 1920
    with pytest.raises(BackgroundError):  # too small for a backdrop
        process_background(_jpeg(320, 200))


async def test_upload_toggles_serve_and_isolation(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
) -> None:
    a, b = two_schools
    url = "/api/v1/tenant/branding/background"
    r = await client.put(
        url, headers={**a.headers(), "Content-Type": "image/jpeg"}, content=_jpeg()
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["has_background"] is True
    assert body["background_on_login"] is False and body["background_on_app"] is False

    # Both toggles off: not announced to the shell (neutral colour shows).
    shell = (await client.get("/api/v1/tenant", headers={"Host": a.host})).json()
    assert shell["background_url"] is None

    # Login toggle on: shell announces it, bytes serve with cache headers.
    r = await client.patch(
        "/api/v1/tenant/branding", headers=a.headers(), json={"background_on_login": True}
    )
    assert r.status_code == 200 and r.json()["background_on_login"] is True
    shell = (await client.get("/api/v1/tenant", headers={"Host": a.host})).json()
    assert shell["background_url"].startswith("/branding/background?v=")
    assert shell["background_on_app"] is False
    version = shell["background_url"].split("v=", 1)[1]
    got = await client.get(f"/api/v1/tenant/background?v={version}", headers={"Host": a.host})
    assert got.status_code == 200 and got.headers["content-type"] == "image/webp"
    assert "immutable" in got.headers["cache-control"]
    # School B never sees A's photo.
    assert (
        await client.get("/api/v1/tenant/background", headers={"Host": b.host})
    ).status_code == 404
    shell_b = (await client.get("/api/v1/tenant", headers={"Host": b.host})).json()
    assert shell_b["background_url"] is None

    # App toggle independent; turning login off keeps app serving.
    r = await client.patch(
        "/api/v1/tenant/branding",
        headers=a.headers(),
        json={"background_on_login": False, "background_on_app": True},
    )
    assert r.json()["background_on_login"] is False and r.json()["background_on_app"] is True
    assert (
        await client.get("/api/v1/tenant/background", headers={"Host": a.host})
    ).status_code == 200

    # Remove: gone everywhere.
    r = await client.delete(url, headers=a.headers())
    assert r.json()["has_background"] is False
    assert (
        await client.get("/api/v1/tenant/background", headers={"Host": a.host})
    ).status_code == 404

    # Invalid bytes refused.
    r = await client.put(url, headers=a.headers(), content=b"<html>no</html>")
    assert r.status_code == 422
