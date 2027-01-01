"""School logo: validation, optimisation, SVG sanitising, monogram/icon PNGs.

Storage (owner decision 2026-12-27): there is no object storage yet, so the
optimised bytes live in `tenant_logo` (one row per school, RLS-scoped,
migration 0038) until R5.5 object storage arrives; the URL shape
(`/branding/logo?v=<hash>`) stays the same then. Nothing here trusts the
file name or the declared Content-Type: the type is sniffed from magic
bytes, raster images are decoded and re-encoded (metadata and any polyglot
payload die there), and SVG is parsed, allow-listed and reserialised.
"""

import hashlib
import io
import re
from dataclasses import dataclass
from xml.etree import ElementTree as ET

from PIL import Image, ImageDraw, ImageFont, ImageOps

MAX_BYTES = 512 * 1024  # upload and stored size cap
MAX_DIMENSION = 4096  # px per side, before resizing
MIN_DIMENSION = 16
MAX_PIXELS = 16_000_000  # decompression-bomb guard, checked before decode
STORED_MAX = 512  # stored raster fits in 512x512 (print + PWA icon source)
ICON_SIZES = (96, 180, 192, 512)

CONTENT_TYPES = ("image/png", "image/jpeg", "image/webp", "image/svg+xml")


class LogoError(ValueError):
    """The upload is not an acceptable logo; the message is shown to the user."""


@dataclass(frozen=True)
class ProcessedLogo:
    data: bytes
    content_type: str
    width: int | None
    height: int | None

    @property
    def sha256(self) -> str:
        return hashlib.sha256(self.data).hexdigest()


def sniff(data: bytes) -> str | None:
    """Content type from magic bytes only (SVG has none: it must parse)."""
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    head = data[:1024].lstrip(b"\xef\xbb\xbf \t\r\n").lower()
    if head.startswith((b"<svg", b"<?xml")):
        return "image/svg+xml"
    return None


def process_logo(data: bytes) -> ProcessedLogo:
    """Validate + optimise an upload, or raise LogoError with a plain reason."""
    if not data:
        raise LogoError("the file is empty")
    if len(data) > MAX_BYTES:
        raise LogoError("the logo is too large: 512 KB at most")
    kind = sniff(data)
    if kind is None:
        raise LogoError("use a PNG, JPG, WebP or SVG logo")
    if kind == "image/svg+xml":
        return _process_svg(data)
    return _process_raster(data, kind)


def _process_raster(data: bytes, kind: str) -> ProcessedLogo:
    try:
        with Image.open(io.BytesIO(data)) as probe:
            width, height = probe.size
            if probe.format not in (
                "PNG",
                "JPEG",
                "WEBP",
                "MPO",
            ):  # MPO = multi-frame JPEG (Facebook/phone downloads)
                raise LogoError("use a PNG, JPG, WebP or SVG logo")
            _check_dimensions(width, height)
            probe.verify()  # structure check; a fresh open below decodes pixels
        with Image.open(io.BytesIO(data)) as image:
            image.seek(0)  # animated uploads keep their first frame only
            frame = ImageOps.exif_transpose(image)
            frame.load()
            frame = frame.copy()
    except LogoError:
        raise
    except Exception as exc:  # truncated/corrupt/bomb: one plain refusal
        raise LogoError("that image could not be read: try another file") from exc
    if max(frame.size) > STORED_MAX:
        frame.thumbnail((STORED_MAX, STORED_MAX), Image.Resampling.LANCZOS)
    out = io.BytesIO()
    if kind == "image/jpeg":
        frame.convert("RGB").save(out, "JPEG", quality=85, optimize=True, progressive=True)
    elif kind == "image/webp":
        frame.save(out, "WEBP", quality=85, method=6)
    else:
        if frame.mode not in ("RGB", "RGBA", "L", "LA", "P"):
            frame = frame.convert("RGBA")
        frame.save(out, "PNG", optimize=True)
    stored = out.getvalue()
    if len(stored) > MAX_BYTES:  # a noisy 512px PNG can still be big: shrink once
        frame.thumbnail((256, 256), Image.Resampling.LANCZOS)
        if kind == "image/png":
            out = io.BytesIO()
            frame.save(out, "PNG", optimize=True)
            stored = out.getvalue()
    if len(stored) > MAX_BYTES:
        raise LogoError("the logo is too large after resizing: use a simpler image")
    return ProcessedLogo(stored, kind, frame.width, frame.height)


def _check_dimensions(width: int, height: int) -> None:
    if width < MIN_DIMENSION or height < MIN_DIMENSION:
        raise LogoError(f"the logo is too small: at least {MIN_DIMENSION}x{MIN_DIMENSION} px")
    if width > MAX_DIMENSION or height > MAX_DIMENSION or width * height > MAX_PIXELS:
        raise LogoError(f"the logo is too big: at most {MAX_DIMENSION} px per side")


# ---- SVG: allow-list tags/attributes, no script, no external references -----------------------

_SVG_TAGS = {
    "svg",
    "g",
    "defs",
    "symbol",
    "use",
    "path",
    "circle",
    "ellipse",
    "rect",
    "line",
    "polyline",
    "polygon",
    "text",
    "tspan",
    "textpath",
    "title",
    "desc",
    "style",
    "lineargradient",
    "radialgradient",
    "stop",
    "clippath",
    "mask",
    "pattern",
    "marker",
}
# Attributes that can run code or pull in another document; hrefs survive only as #fragment.
_DANGEROUS_ATTR = re.compile(r"^(on\w+|href|xlink:href|src|action|formaction|background)$", re.I)
_UNSAFE_CSS = re.compile(
    r"url\s*\(|@import|expression\s*\(|javascript:|-moz-binding|behavior\s*:", re.I
)
_NUMBER = re.compile(r"^([0-9]*\.?[0-9]+)(px)?$")


def _local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1].lower()


def _process_svg(data: bytes) -> ProcessedLogo:
    text = data.decode("utf-8", errors="strict") if _is_utf8(data) else ""
    if not text or "<!doctype" in text.lower() or "<!entity" in text.lower():
        raise LogoError("that SVG is not allowed: remove scripts and external references")
    try:
        root = ET.fromstring(text)  # noqa: S314 (DOCTYPE/ENTITY refused above; no external fetch)
    except ET.ParseError as exc:
        raise LogoError("that SVG could not be read: try another file") from exc
    if _local(root.tag) != "svg":
        raise LogoError("use a PNG, JPG, WebP or SVG logo")
    width, height = _svg_dimensions(root)
    _sanitize_svg(root)
    ET.register_namespace("", "http://www.w3.org/2000/svg")
    ET.register_namespace("xlink", "http://www.w3.org/1999/xlink")
    stored = ET.tostring(root, encoding="utf-8", xml_declaration=True)
    if len(stored) > MAX_BYTES:
        raise LogoError("the logo is too large: 512 KB at most")
    return ProcessedLogo(stored, "image/svg+xml", width, height)


def _is_utf8(data: bytes) -> bool:
    try:
        data.decode("utf-8")
        return True
    except UnicodeDecodeError:
        return False


def _svg_dimensions(root: ET.Element) -> tuple[int | None, int | None]:
    def num(value: str | None) -> int | None:
        match = _NUMBER.match((value or "").strip())
        return round(float(match.group(1))) if match else None

    width, height = num(root.get("width")), num(root.get("height"))
    if width is None or height is None:
        parts = re.split(r"[\s,]+", (root.get("viewBox") or "").strip())
        if len(parts) == 4:
            try:
                width, height = round(float(parts[2])), round(float(parts[3]))
            except ValueError:
                width = height = None
    if width is not None and height is not None:
        _check_dimensions(width, height)
    return width, height


def _sanitize_svg(root: ET.Element) -> None:
    """Strip anything active; refuse tags outside the drawing allow-list."""
    for element in root.iter():
        if _local(element.tag) not in _SVG_TAGS:
            raise LogoError("that SVG is not allowed: remove scripts and external references")
        for name in list(element.attrib):
            local = name.rsplit("}", 1)[-1]
            value = element.attrib[name]
            if _DANGEROUS_ATTR.match(local) or local.lower().startswith("on"):
                if local.lower() in ("href",) and value.strip().startswith("#"):
                    continue  # internal reference (gradient/clip/use) only
                del element.attrib[name]
            elif local.lower() == "style" and _UNSAFE_CSS.search(value):
                del element.attrib[name]
            elif "url(" in value.lower() and not re.fullmatch(
                r"\s*url\(#[A-Za-z0-9_.:-]+\)\s*", value, re.I
            ):
                del element.attrib[name]  # fill="url(#grad)" stays; external paint goes
        if _local(element.tag) == "style" and element.text and _UNSAFE_CSS.search(element.text):
            raise LogoError("that SVG is not allowed: remove scripts and external references")


# ---- Monogram + PWA icons ----------------------------------------------------------------------


def initials(name: str) -> str:
    """First letters of the first two words ('Al-Noor School' -> 'AN')."""
    words = [w for w in re.split(r"[\s\-]+", name.strip()) if w]
    letters = [next((c for c in w if c.isalnum()), "") for w in words[:2]]
    return "".join(c.upper() for c in letters if c) or "S"


def _rgb(hex_color: str, fallback: tuple[int, int, int]) -> tuple[int, int, int]:
    if re.fullmatch(r"#[0-9a-fA-F]{6}", hex_color or ""):
        return tuple(int(hex_color[i : i + 2], 16) for i in (1, 3, 5))  # type: ignore[return-value]
    return fallback


def _gradient(size: int, primary: str, gradient: str) -> Image.Image:
    top, bottom = _rgb(primary, (30, 64, 175)), _rgb(gradient, (59, 130, 246))
    strip = Image.new("RGB", (1, size))
    for y in range(size):
        t = y / max(size - 1, 1)
        pixel = tuple(round(a + (b - a) * t) for a, b in zip(top, bottom, strict=True))
        strip.putpixel((0, y), pixel)
    return strip.resize((size, size))


def _circle_mask(size: int) -> Image.Image:
    """Full-diameter circle mask (supersampled edge): launchers that show the
    "any" icon in a square frame still display a round icon."""
    scale = 4
    mask = Image.new("L", (size * scale, size * scale), 0)
    ImageDraw.Draw(mask).ellipse((0, 0, size * scale - 1, size * scale - 1), fill=255)
    return mask.resize((size, size), Image.Resampling.LANCZOS)


def monogram_png(
    name: str, primary: str, gradient: str, foreground: str, size: int, shape: str = "maskable"
) -> bytes:
    """The no-logo fallback icon: initials on the school's gradient.
    shape="maskable": full bleed, initials in the safe zone.
    shape="circle": transparent corners, gradient disc filling the frame."""
    image = _gradient(size, primary, gradient).convert("RGBA")
    if shape == "circle":
        image.putalpha(_circle_mask(size))
    draw = ImageDraw.Draw(image)
    text = initials(name)
    font = ImageFont.load_default(size=max(8, round(size * 0.36)))
    draw.text(
        (size / 2, size / 2),
        text,
        font=font,
        anchor="mm",
        fill=(*_rgb(foreground, (255, 255, 255)), 255),
    )
    out = io.BytesIO()
    image.save(out, "PNG", optimize=True)
    return out.getvalue()


def icon_png(
    logo: ProcessedLogo | None,
    name: str,
    primary: str,
    gradient: str,
    foreground: str,
    size: int,
    shape: str = "maskable",
) -> bytes:
    """PWA icon at `size`: the uploaded raster logo centred on the brand
    gradient, else the monogram. shape="maskable": full-bleed square, logo
    inside the safe zone for the launcher's own crop. shape="circle": the
    disc is drawn here with transparent corners and the logo nearly filling
    it, so launchers that show the "any" icon un-cropped (square frame) and
    home-screen shortcuts still show the same round icon as maskable ones.
    An SVG logo has no rasteriser here, so its PNG icons are the monogram."""
    if logo is None or logo.content_type == "image/svg+xml":
        return monogram_png(name, primary, gradient, foreground, size, shape)
    try:
        with Image.open(io.BytesIO(logo.data)) as image:
            frame = image.convert("RGBA")
    except Exception:
        return monogram_png(name, primary, gradient, foreground, size, shape)
    canvas = _gradient(size, primary, gradient).convert("RGBA")
    if shape == "circle":
        canvas.putalpha(_circle_mask(size))
    # Maskable: inside the safe-zone circle, so a round crop never cuts the
    # logo. Circle: we own the crop, so the logo fills the disc.
    inner = round(size * (0.94 if shape == "circle" else 0.62))
    frame.thumbnail((inner, inner), Image.Resampling.LANCZOS)
    canvas.alpha_composite(frame, ((size - frame.width) // 2, (size - frame.height) // 2))
    if shape == "circle":
        # The logo's own corners must not poke outside the disc.
        canvas.putalpha(
            Image.composite(
                canvas.getchannel("A"), Image.new("L", (size, size), 0), _circle_mask(size)
            )
        )
    out = io.BytesIO()
    canvas.save(out, "PNG", optimize=True)
    return out.getvalue()


# ---- Storage: tenant_logo row (RLS-scoped; platform passes tenant_id explicitly) ----------------
# Imported here so the pure validation above stays importable without the DB stack.
from typing import TYPE_CHECKING, Any  # noqa: E402

from sqlalchemy import text  # noqa: E402
from starlette.responses import Response  # noqa: E402

if TYPE_CHECKING:
    from uuid import UUID

    from sqlalchemy.ext.asyncio import AsyncSession


def logo_url(sha256: str) -> str:
    """Same-origin, versioned logo URL the web shell puts in <img src>."""
    return f"/branding/logo?v={sha256[:16]}"


_META_SQL = (
    "SELECT content_type, sha256, width, height, octet_length(data) AS bytes FROM tenant_logo"
)
_FETCH_SQL = "SELECT content_type, data, sha256, width, height FROM tenant_logo"


async def logo_meta(session: "AsyncSession", tenant_id: "UUID | None" = None) -> Any:
    """Logo metadata (never bytes) or None. tenant_id=None relies on RLS (school
    requests); the platform role bypasses RLS and must pass it."""
    if tenant_id is None:
        return (await session.execute(text(_META_SQL))).first()
    return (
        await session.execute(text(_META_SQL + " WHERE tenant_id = :t"), {"t": tenant_id})
    ).first()


async def fetch_logo(session: "AsyncSession", tenant_id: "UUID | None" = None) -> Any:
    if tenant_id is None:
        return (await session.execute(text(_FETCH_SQL))).first()
    return (
        await session.execute(text(_FETCH_SQL + " WHERE tenant_id = :t"), {"t": tenant_id})
    ).first()


async def store_logo(session: "AsyncSession", tenant_id: "UUID", logo: ProcessedLogo) -> None:
    await session.execute(
        text(
            "INSERT INTO tenant_logo (tenant_id, content_type, data, width, height, sha256)"
            " VALUES (:t, :ct, :data, :w, :h, :sha)"
            " ON CONFLICT (tenant_id) DO UPDATE SET content_type = EXCLUDED.content_type,"
            " data = EXCLUDED.data, width = EXCLUDED.width, height = EXCLUDED.height,"
            " sha256 = EXCLUDED.sha256"
        ),
        {
            "t": tenant_id,
            "ct": logo.content_type,
            "data": logo.data,
            "w": logo.width,
            "h": logo.height,
            "sha": logo.sha256,
        },
    )


async def delete_logo(session: "AsyncSession", tenant_id: "UUID | None" = None) -> bool:
    if tenant_id is None:
        row = (await session.execute(text("DELETE FROM tenant_logo RETURNING tenant_id"))).first()
    else:
        row = (
            await session.execute(
                text("DELETE FROM tenant_logo WHERE tenant_id = :t RETURNING tenant_id"),
                {"t": tenant_id},
            )
        ).first()
    return row is not None


def is_versioned(v: str | None, etag: str) -> bool:
    """True only when ?v= is the content hash prefix logo_url() issued.
    A design-version v (icon URLs use ?v=3) must not earn immutable caching:
    the URL would not change when the school changes its logo."""
    return bool(v) and len(v) >= 16 and etag.startswith(v)


def logo_response(
    data: bytes, content_type: str, etag: str, *, versioned: bool, if_none_match: str | None
) -> Response:
    """Logo bytes with cache + anti-sniffing headers. A versioned URL (?v=hash)
    may cache for a year; an unversioned one revalidates. The CSP sandbox
    means even a hostile SVG cannot script if opened directly."""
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
