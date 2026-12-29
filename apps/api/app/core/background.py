"""School background photo (building image) for login / app backdrop.

Owner decision 2026-12-29: school Settings (not Super Admin) uploads one HD
photo; two toggles decide where it shows (login background, app background
after login). Off / no photo = neutral page colour. Same storage pattern as
the logo: optimised bytes in `tenant_background` (RLS, migration 0057) until
object storage. Raster only (no SVG backdrop), type sniffed, decoded and
re-encoded <=1920px wide so metadata/polyglots die and phones stay fast.
"""

import hashlib
import io
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from PIL import Image, ImageOps
from sqlalchemy import text
from starlette.responses import Response

from app.core.logo import sniff

if TYPE_CHECKING:
    from uuid import UUID

    from sqlalchemy.ext.asyncio import AsyncSession

MAX_UPLOAD_BYTES = 8 * 1024 * 1024  # HD phone photo in
MAX_STORED_BYTES = 1536 * 1024  # after compression
MAX_DIMENSION = 6000
MIN_WIDTH, MIN_HEIGHT = 640, 360  # a backdrop must not be a thumbnail
MAX_PIXELS = 32_000_000
STORED_MAX_WIDTH = 1920


class BackgroundError(ValueError):
    """The upload is not an acceptable background photo; shown to the user."""


@dataclass(frozen=True)
class ProcessedBackground:
    data: bytes
    content_type: str
    width: int
    height: int

    @property
    def sha256(self) -> str:
        return hashlib.sha256(self.data).hexdigest()


def process_background(data: bytes) -> ProcessedBackground:
    if not data:
        raise BackgroundError("the file is empty")
    if len(data) > MAX_UPLOAD_BYTES:
        raise BackgroundError("the photo is too large: 8 MB at most")
    kind = sniff(data)
    if kind not in ("image/png", "image/jpeg", "image/webp"):
        raise BackgroundError("use a JPG, PNG or WebP photo")
    try:
        with Image.open(io.BytesIO(data)) as probe:
            width, height = probe.size
            if probe.format not in ("PNG", "JPEG", "WEBP", "MPO"):  # MPO = multi-frame JPEG (Facebook/phone downloads)
                raise BackgroundError("use a JPG, PNG or WebP photo")
            if width < MIN_WIDTH or height < MIN_HEIGHT:
                raise BackgroundError(
                    f"the photo is too small: at least {MIN_WIDTH}x{MIN_HEIGHT} px"
                )
            if width > MAX_DIMENSION or height > MAX_DIMENSION or width * height > MAX_PIXELS:
                raise BackgroundError("the photo is too big: try a smaller HD photo")
            probe.verify()
        with Image.open(io.BytesIO(data)) as image:
            image.seek(0)
            frame = ImageOps.exif_transpose(image)
            frame.load()
            frame = frame.convert("RGB").copy()
    except BackgroundError:
        raise
    except Exception as exc:
        raise BackgroundError("that photo could not be read: try another file") from exc
    if frame.width > STORED_MAX_WIDTH:
        frame.thumbnail((STORED_MAX_WIDTH, STORED_MAX_WIDTH * 2), Image.Resampling.LANCZOS)
    for quality in (82, 72, 62, 52):
        out = io.BytesIO()
        frame.save(out, "WEBP", quality=quality, method=6)
        stored = out.getvalue()
        if len(stored) <= MAX_STORED_BYTES:
            return ProcessedBackground(stored, "image/webp", frame.width, frame.height)
    raise BackgroundError("the photo is too large after compression: use a simpler photo")


def background_url(sha256: str) -> str:
    return f"/branding/background?v={sha256[:16]}"


_META_SQL = (
    "SELECT content_type, sha256, width, height, octet_length(data) AS bytes FROM tenant_background"
)
_FETCH_SQL = "SELECT content_type, data, sha256, width, height FROM tenant_background"


async def background_meta(session: "AsyncSession") -> Any:
    return (await session.execute(text(_META_SQL))).first()


async def fetch_background(session: "AsyncSession") -> Any:
    return (await session.execute(text(_FETCH_SQL))).first()


async def store_background(
    session: "AsyncSession", tenant_id: "UUID", photo: ProcessedBackground
) -> None:
    await session.execute(
        text(
            "INSERT INTO tenant_background (tenant_id, content_type, data, width, height, sha256)"
            " VALUES (:t, :ct, :data, :w, :h, :sha)"
            " ON CONFLICT (tenant_id) DO UPDATE SET content_type = EXCLUDED.content_type,"
            " data = EXCLUDED.data, width = EXCLUDED.width, height = EXCLUDED.height,"
            " sha256 = EXCLUDED.sha256"
        ),
        {
            "t": tenant_id,
            "ct": photo.content_type,
            "data": photo.data,
            "w": photo.width,
            "h": photo.height,
            "sha": photo.sha256,
        },
    )


async def delete_background(session: "AsyncSession") -> bool:
    row = (await session.execute(text("DELETE FROM tenant_background RETURNING tenant_id"))).first()
    return row is not None


def background_response(
    data: bytes, content_type: str, etag: str, *, versioned: bool, if_none_match: str | None
) -> Response:
    headers = {
        "ETag": f'"{etag}"',
        "Cache-Control": (
            "public, max-age=31536000, immutable" if versioned else "public, max-age=300"
        ),
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "Content-Disposition": "inline",
    }
    if if_none_match and if_none_match.strip().strip('"') == etag:
        return Response(status_code=304, headers=headers)
    return Response(content=data, media_type=content_type, headers=headers)
