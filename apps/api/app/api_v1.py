"""Core /api/v1 endpoints: current school (branding + modules), branches, academic sessions.

Queries never filter by tenant_id themselves: RLS does it from app.tenant_id, which is
the point of this slice (a forgotten WHERE cannot leak another school's rows).
Branch shapes follow the web mocks; /tenant is the trimmed pre-login shape (no status/limits).
"""

import hashlib
from datetime import date
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import text

from app.core.academic import MAX_SESSION_MONTHS, session_too_long
from app.core.background import (
    MAX_UPLOAD_BYTES as BG_MAX_BYTES,
)
from app.core.background import (
    BackgroundError,
    background_meta,
    background_response,
    background_url,
    delete_background,
    fetch_background,
    process_background,
    store_background,
)
from app.core.colors import BRAND_COLOR_DEFAULTS, Color
from app.core.flags import enabled_flags
from app.core.locks import SHORT_LOCK_WAIT
from app.core.logo import (
    ICON_SIZES,
    LogoError,
    ProcessedLogo,
    delete_logo,
    fetch_logo,
    icon_png,
    is_versioned,
    logo_meta,
    logo_response,
    logo_url,
    process_logo,
    store_logo,
)
from app.core.logo import MAX_BYTES as LOGO_MAX_BYTES
from app.core.rbac import Access, branch_in_scope, guard, not_found
from app.core.schemas import TENANT_ERRORS, UNAUTHORIZED, ApiError
from app.core.storage import StorageError, delete_object_best_effort, fetch_object
from app.core.tenancy import CurrentTenantDB, PublicTenantDB
from app.modules import REGISTRY

router = APIRouter(prefix="/api/v1", tags=["core"], responses=TENANT_ERRORS)

# Only modules the code can serve are announced to the shell (QA Q1): a stray or mistyped
# tenant_modules row must not show a menu item whose API is 404.
REGISTERED_MODULE_KEYS = sorted(m.key for m in REGISTRY)


class PublicTenant(BaseModel):
    """Pre-login shell context. Deliberately excludes status, plan limits and ids (T6)."""

    name: str
    short_name: str
    school_code: str  # public code people type to reach this school (FSS01; 0075)
    logo_url: str | None
    logo_content_type: str | None  # of the uploaded logo; None for legacy/no logo
    # The five dynamic brand colours; platform defaults when the school has no row.
    primary_color: str
    gradient_color: str
    background_color: str
    success_color: str
    warning_color: str
    primary_foreground_color: str | None
    show_powered_by: bool
    default_locale: str
    background_url: str | None
    background_on_login: bool
    background_on_app: bool
    modules: list[str]  # enabled module keys that exist in the code registry
    feature_flags: list[str]  # flag keys on for this school (no stages, no pilot lists)


class Branch(BaseModel):
    id: UUID
    tenant_id: UUID
    name: str
    address: str | None
    is_main: bool
    is_active: bool


class BranchCreate(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    address: str | None = Field(default=None, max_length=500)


@router.get("/tenant", operation_id="getTenant")
async def get_tenant(db: PublicTenantDB) -> PublicTenant:
    """Public school context for the web shell (pre-login): branding, enabled module keys
    and enabled feature-flag keys."""
    s = db.session
    row = (
        await s.execute(
            text(
                "SELECT t.name, t.school_code, coalesce(b.short_name, t.name) AS short_name,"
                " b.logo_key AS legacy_logo_url, l.sha256 AS logo_sha,"
                " l.content_type AS logo_content_type,"
                " coalesce(b.primary_color, :d_primary) AS primary_color,"
                " coalesce(b.gradient_color, :d_gradient) AS gradient_color,"
                " coalesce(b.background_color, :d_background) AS background_color,"
                " coalesce(b.success_color, :d_success) AS success_color,"
                " coalesce(b.warning_color, :d_warning) AS warning_color,"
                " b.primary_foreground_color,"
                " coalesce(b.show_powered_by, true) AS show_powered_by,"
                " coalesce(b.default_locale, 'en') AS default_locale,"
                " coalesce(b.background_on_login, false) AS background_on_login,"
                " coalesce(b.background_on_app, false) AS background_on_app,"
                " bg.sha256 AS background_sha"
                " FROM tenants t LEFT JOIN tenant_branding b ON b.tenant_id = t.id"
                " LEFT JOIN tenant_logo l ON l.tenant_id = t.id"
                " LEFT JOIN tenant_background bg ON bg.tenant_id = t.id"
            ),
            {
                "d_primary": BRAND_COLOR_DEFAULTS["primary_color"],
                "d_gradient": BRAND_COLOR_DEFAULTS["gradient_color"],
                "d_background": BRAND_COLOR_DEFAULTS["background_color"],
                "d_success": BRAND_COLOR_DEFAULTS["success_color"],
                "d_warning": BRAND_COLOR_DEFAULTS["warning_color"],
            },
        )
    ).one()
    modules = (
        await s.execute(
            text(
                "SELECT module_key FROM tenant_modules"
                " WHERE enabled AND module_key = ANY(:keys) ORDER BY module_key"
            ),
            {"keys": REGISTERED_MODULE_KEYS},
        )
    ).scalars()
    fields = row._asdict()
    # An uploaded logo wins over the legacy platform-set path (logo_key).
    sha, legacy = fields.pop("logo_sha"), fields.pop("legacy_logo_url")
    fields["logo_url"] = logo_url(sha) if sha else legacy
    if not sha:
        fields["logo_content_type"] = None
    bg_sha = fields.pop("background_sha")
    show_bg = fields["background_on_login"] or fields["background_on_app"]
    fields["background_url"] = background_url(bg_sha) if bg_sha and show_bg else None
    return PublicTenant(**fields, modules=list(modules), feature_flags=await enabled_flags(s))


DENIED: dict[int | str, dict[str, object]] = {
    **UNAUTHORIZED,
    403: {"model": ApiError, "description": "Permission denied"},
    404: {"model": ApiError, "description": "Not found (also when outside your branches)"},
}


class BrandingColors(BaseModel):
    """The school's five dynamic brand colours + logo state (white-label theme)."""

    primary_color: str
    gradient_color: str
    background_color: str
    success_color: str
    warning_color: str
    logo_url: str | None = None  # uploaded logo (versioned) or legacy path
    has_logo: bool = False  # an uploaded logo exists (removable here)
    logo_content_type: str | None = None
    default_locale: str = "en"
    background_url: str | None = None
    has_background: bool = False
    background_on_login: bool = False
    background_on_app: bool = False


class BrandingColorsUpdate(BaseModel):
    """Any subset; omitted or null fields keep their current colour."""

    primary_color: Color | None = None
    gradient_color: Color | None = None
    background_color: Color | None = None
    success_color: Color | None = None
    warning_color: Color | None = None
    default_locale: Literal["en", "ur", "roman"] | None = None
    background_on_login: bool | None = None
    background_on_app: bool | None = None


_COLOR_COLUMNS = tuple(BRAND_COLOR_DEFAULTS)  # fixed names, never user input


async def _branding_colors(db: CurrentTenantDB) -> BrandingColors:
    row = (
        await db.session.execute(
            text(
                "SELECT primary_color, gradient_color, background_color, success_color,"
                " warning_color, logo_key, default_locale, background_on_login, background_on_app"
                " FROM tenant_branding"
            )
        )
    ).first()  # RLS: only this school's row can come back
    meta = await logo_meta(db.session)
    bg = await background_meta(db.session)
    fields = {k: row._asdict()[k] for k in _COLOR_COLUMNS} if row else dict(BRAND_COLOR_DEFAULTS)
    return BrandingColors(
        **fields,
        default_locale=(row.default_locale if row and row.default_locale else "en"),
        logo_url=logo_url(meta.sha256) if meta else (row.logo_key if row else None),
        has_logo=meta is not None,
        logo_content_type=meta.content_type if meta else None,
        background_url=background_url(bg.sha256) if bg else None,
        has_background=bg is not None,
        background_on_login=bool(row.background_on_login) if row else False,
        background_on_app=bool(row.background_on_app) if row else False,
    )


@router.get("/tenant/branding", operation_id="getTenantBranding", responses=DENIED)
async def get_tenant_branding(
    db: CurrentTenantDB, _: Annotated[Access, guard("settings.view")]
) -> BrandingColors:
    """This school's brand colours for the settings screen (defaults if never set)."""
    return await _branding_colors(db)


@router.patch("/tenant/branding", operation_id="updateTenantBranding", responses=DENIED)
async def update_tenant_branding(
    body: BrandingColorsUpdate,
    db: CurrentTenantDB,
    _: Annotated[Access, guard("settings.manage")],
) -> BrandingColors:
    """Set this school's brand colours. settings is a school-wide area, so only an
    all-branches settings manager (admin/principal by default) can change the theme;
    RLS plus the column grant keep the write to this school's colour columns."""
    changes = body.model_dump(exclude_unset=True, exclude_none=True)
    if changes:
        row = (
            await db.session.execute(
                text(
                    "UPDATE tenant_branding SET"
                    " primary_color = coalesce(:primary_color, primary_color),"
                    " gradient_color = coalesce(:gradient_color, gradient_color),"
                    " background_color = coalesce(:background_color, background_color),"
                    " success_color = coalesce(:success_color, success_color),"
                    " warning_color = coalesce(:warning_color, warning_color),"
                    " default_locale = coalesce(:default_locale, default_locale),"
                    " background_on_login = coalesce(:background_on_login, background_on_login),"
                    " background_on_app = coalesce(:background_on_app, background_on_app)"
                    " RETURNING tenant_id"
                ),
                {
                    **{name: changes.get(name) for name in _COLOR_COLUMNS},
                    "default_locale": changes.get("default_locale"),
                    "background_on_login": changes.get("background_on_login"),
                    "background_on_app": changes.get("background_on_app"),
                },
            )
        ).first()
        if row is None:
            raise not_found("branding")
    return await _branding_colors(db)


async def _read_logo_body(request: Request) -> bytes:
    """The raw upload, capped while reading (never buffered past the limit)."""
    declared = request.headers.get("content-length", "")
    if declared.isdigit() and int(declared) > LOGO_MAX_BYTES:
        raise HTTPException(status_code=413, detail="the logo is too large: 512 KB at most")
    chunks = bytearray()
    async for chunk in request.stream():
        chunks += chunk
        if len(chunks) > LOGO_MAX_BYTES:
            raise HTTPException(status_code=413, detail="the logo is too large: 512 KB at most")
    return bytes(chunks)


@router.put("/tenant/branding/logo", operation_id="uploadTenantLogo", responses=DENIED)
async def upload_tenant_logo(
    request: Request,
    db: CurrentTenantDB,
    _: Annotated[Access, guard("settings.manage")],
) -> BrandingColors:
    """Upload/replace this school's logo (raw PNG/JPG/WebP/SVG bytes, 512 KB
    max). The type is sniffed, raster is re-encoded at <=512px, SVG is
    sanitised; RLS keeps the row this school's. settings.manage, school-wide."""
    try:
        processed = process_logo(await _read_logo_body(request))
    except LogoError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    await store_logo(db.session, db.tenant_id, processed)
    return await _branding_colors(db)


@router.delete("/tenant/branding/logo", operation_id="removeTenantLogo", responses=DENIED)
async def remove_tenant_logo(
    db: CurrentTenantDB, _: Annotated[Access, guard("settings.manage")]
) -> BrandingColors:
    """Remove the uploaded logo; the monogram fallback takes over everywhere."""
    await delete_logo(db.session)
    return await _branding_colors(db)


async def _read_background_body(request: Request) -> bytes:
    declared = request.headers.get("content-length", "")
    if declared.isdigit() and int(declared) > BG_MAX_BYTES:
        raise HTTPException(status_code=413, detail="the photo is too large: 8 MB at most")
    chunks = bytearray()
    async for chunk in request.stream():
        chunks += chunk
        if len(chunks) > BG_MAX_BYTES:
            raise HTTPException(status_code=413, detail="the photo is too large: 8 MB at most")
    return bytes(chunks)


@router.put("/tenant/branding/background", operation_id="uploadTenantBackground", responses=DENIED)
async def upload_tenant_background(
    request: Request,
    db: CurrentTenantDB,
    _: Annotated[Access, guard("settings.manage")],
) -> BrandingColors:
    """Upload/replace this school's background photo (JPG/PNG/WebP, 8 MB max,
    stored compressed <=1920px). School Settings only, never Super Admin."""
    try:
        processed = process_background(await _read_background_body(request))
    except BackgroundError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    old_key = await store_background(db.session, db.tenant_id, processed)
    colors = await _branding_colors(db)
    # Commit before deleting the replaced object, so a rollback can never
    # leave the row pointing at a deleted R2 object (pdf.py precedent).
    await db.session.commit()
    await delete_object_best_effort(old_key, db.tenant_id)
    return colors


@router.delete(
    "/tenant/branding/background", operation_id="removeTenantBackground", responses=DENIED
)
async def remove_tenant_background(
    db: CurrentTenantDB, _: Annotated[Access, guard("settings.manage")]
) -> BrandingColors:
    old_key = await delete_background(db.session)
    colors = await _branding_colors(db)
    await db.session.commit()
    await delete_object_best_effort(old_key, db.tenant_id)
    return colors


@router.get("/tenant/background", operation_id="getTenantBackground")
async def get_tenant_background(request: Request, db: PublicTenantDB) -> Response:
    """Background photo bytes (public like the logo: it is the pre-login
    backdrop when that toggle is on, and Settings previews it; the toggles
    control display, RLS scopes bytes to the resolved school)."""
    row = await fetch_background(db.session)
    if row is None:
        raise HTTPException(status_code=404, detail="no background")
    if_none_match = request.headers.get("if-none-match")
    if if_none_match and if_none_match.strip().strip('"') == row.sha256:
        return background_response(
            b"",
            row.content_type,
            row.sha256,
            versioned=is_versioned(request.query_params.get("v"), row.sha256),
            if_none_match=if_none_match,
        )
    if row.data is not None:
        data = bytes(row.data)
    else:
        try:
            data = await fetch_object(
                row.storage_key,
                db.tenant_id,
                max_bytes=row.byte_size,
                expected_sha256=row.sha256,
            )
        except StorageError:
            raise HTTPException(status_code=502, detail="background photo unavailable") from None
    return background_response(
        data,
        row.content_type,
        row.sha256,
        versioned=is_versioned(request.query_params.get("v"), row.sha256),
        if_none_match=request.headers.get("if-none-match"),
    )


@router.get("/tenant/logo", operation_id="getTenantLogo")
async def get_tenant_logo(request: Request, db: PublicTenantDB) -> Response:
    """The school's uploaded logo bytes for the login page/shell/print (public:
    it is on the pre-login screen; RLS scopes it to the resolved school)."""
    row = await fetch_logo(db.session)
    if row is None:
        raise HTTPException(status_code=404, detail="no logo")
    return logo_response(
        bytes(row.data),
        row.content_type,
        row.sha256,
        versioned=is_versioned(request.query_params.get("v"), row.sha256),
        if_none_match=request.headers.get("if-none-match"),
    )


@router.get("/tenant/logo/icon/{size}", operation_id="getTenantLogoIcon")
async def get_tenant_logo_icon(size: str, request: Request, db: PublicTenantDB) -> Response:
    """PWA icon PNG (96/180/192/512): uploaded raster logo on the brand
    gradient, else the initials monogram in the school colours."""
    if not size.isdigit() or int(size) not in ICON_SIZES:
        raise HTTPException(status_code=404, detail="no such icon size")
    size_px = int(size)
    row = (
        await db.session.execute(
            text(
                "SELECT coalesce(b.short_name, t.name) AS name,"
                " coalesce(b.primary_color, :d_primary) AS primary_color,"
                " coalesce(b.gradient_color, :d_gradient) AS gradient_color,"
                " coalesce(b.primary_foreground_color, '#ffffff') AS foreground"
                " FROM tenants t LEFT JOIN tenant_branding b ON b.tenant_id = t.id"
            ),
            {
                "d_primary": BRAND_COLOR_DEFAULTS["primary_color"],
                "d_gradient": BRAND_COLOR_DEFAULTS["gradient_color"],
            },
        )
    ).one()
    meta = await fetch_logo(db.session)
    logo = (
        ProcessedLogo(bytes(meta.data), meta.content_type, meta.width, meta.height)
        if meta
        else None
    )
    shape = request.query_params.get("shape", "maskable")
    if shape not in ("maskable", "circle"):
        raise HTTPException(status_code=404, detail="no such icon shape")
    png = icon_png(
        logo, row.name, row.primary_color, row.gradient_color, row.foreground, size_px, shape
    )
    etag = hashlib.sha256(png).hexdigest()
    return logo_response(
        png,
        "image/png",
        etag,
        versioned=is_versioned(request.query_params.get("v"), etag),
        if_none_match=request.headers.get("if-none-match"),
    )


class BranchUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    address: str | None = Field(default=None, max_length=500)
    is_active: bool | None = None


async def _branch(db: CurrentTenantDB, access: Access, branch_id: UUID, key: str) -> Branch:
    """One branch, or 404 when it doesn't exist or is outside the user's branches."""
    if not branch_in_scope(access, key, branch_id):
        raise not_found("branch")
    row = (
        await db.session.execute(
            text(
                "SELECT id, tenant_id, name, address, is_main, is_active"
                " FROM branches WHERE id = :id"
            ),
            {"id": branch_id},
        )
    ).first()
    if row is None:
        raise not_found("branch")
    return Branch.model_validate(row._asdict())


@router.get("/branches", operation_id="listBranches", responses=DENIED)
async def list_branches(
    db: CurrentTenantDB, access: Annotated[Access, guard("branches.view")]
) -> list[Branch]:
    allowed = access.allowed_branch_ids("branches.view")  # None = all branches
    rows = (
        await db.session.execute(
            text(
                "SELECT id, tenant_id, name, address, is_main, is_active FROM branches"
                " WHERE (CAST(:all AS boolean) OR id = ANY(:ids))"
                " ORDER BY is_main DESC, name, id"
            ),
            {"all": allowed is None, "ids": sorted(allowed or [])},
        )
    ).all()
    return [Branch.model_validate(r._asdict()) for r in rows]


@router.get("/branches/{branch_id}", operation_id="getBranch", responses=DENIED)
async def get_branch(
    branch_id: UUID, db: CurrentTenantDB, access: Annotated[Access, guard("branches.view")]
) -> Branch:
    return await _branch(db, access, branch_id, "branches.view")


@router.post("/branches", status_code=201, operation_id="createBranch", responses=DENIED)
async def create_branch(
    body: BranchCreate,
    db: CurrentTenantDB,
    _: Annotated[Access, guard("branches.manage", school_wide=True)],
) -> Branch:
    row = (
        await db.session.execute(
            text(
                "INSERT INTO branches (name, address) VALUES (:name, :address)"
                " RETURNING id, tenant_id, name, address, is_main, is_active"
            ),
            {"name": body.name, "address": body.address},
        )
    ).one()
    return Branch.model_validate(row._asdict())


@router.patch("/branches/{branch_id}", operation_id="updateBranch", responses=DENIED)
async def update_branch(
    branch_id: UUID,
    body: BranchUpdate,
    db: CurrentTenantDB,
    access: Annotated[Access, guard("branches.manage")],
) -> Branch:
    """Branches are never deleted (data points at them): deactivate instead. The main
    campus can't be deactivated."""
    current = await _branch(db, access, branch_id, "branches.manage")
    if body.is_active is not None and access.allowed_branch_ids("branches.manage") is not None:
        raise HTTPException(
            status_code=403, detail="only an all-branches manager can (de)activate a branch"
        )
    if body.is_active is False and current.is_main:
        raise HTTPException(status_code=409, detail="the main branch cannot be deactivated")
    fields = body.model_dump(exclude_unset=True)
    if fields.get("name") is None:
        fields.pop("name", None)
    if fields.get("is_active") is None:
        fields.pop("is_active", None)
    merged = {**current.model_dump(), **fields}
    row = (
        await db.session.execute(
            text(
                "UPDATE branches SET name = :name, address = :address, is_active = :is_active"
                " WHERE id = :id RETURNING id, tenant_id, name, address, is_main, is_active"
            ),
            {**{k: merged[k] for k in ("name", "address", "is_active")}, "id": branch_id},
        )
    ).one()
    return Branch.model_validate(row._asdict())


# ---- Academic sessions (school-wide) ----


class AcademicSession(BaseModel):
    id: UUID
    name: str
    starts_on: date
    ends_on: date
    is_current: bool


class AcademicSessionCreate(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    starts_on: date
    ends_on: date
    is_current: bool = False


class AcademicSessionUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=100)
    starts_on: date | None = None
    ends_on: date | None = None


def _check_dates(starts_on: date, ends_on: date) -> None:
    if ends_on <= starts_on:
        raise HTTPException(status_code=422, detail="ends_on must be after starts_on")
    if session_too_long(starts_on, ends_on):
        detail = f"a session cannot be longer than {MAX_SESSION_MONTHS} months"
        raise HTTPException(status_code=422, detail=detail)


async def _unset_current(db: CurrentTenantDB) -> None:
    await db.session.execute(
        text("UPDATE academic_sessions SET is_current = false WHERE is_current")
    )


async def _session(db: CurrentTenantDB, session_id: UUID) -> AcademicSession:
    row = (
        await db.session.execute(
            text(
                "SELECT id, name, starts_on, ends_on, is_current"
                " FROM academic_sessions WHERE id = :id"
            ),
            {"id": session_id},
        )
    ).first()
    if row is None:
        raise not_found("academic session")
    return AcademicSession.model_validate(row._asdict())


@router.get("/academic-sessions", operation_id="listAcademicSessions", responses=DENIED)
async def list_sessions(
    db: CurrentTenantDB, _: Annotated[Access, guard("sessions.view")]
) -> list[AcademicSession]:
    rows = (
        await db.session.execute(
            text(
                "SELECT id, name, starts_on, ends_on, is_current FROM academic_sessions"
                " ORDER BY starts_on DESC, id"
            )
        )
    ).all()
    return [AcademicSession.model_validate(r._asdict()) for r in rows]


@router.post(
    "/academic-sessions", status_code=201, operation_id="createAcademicSession", responses=DENIED
)
async def create_session(
    body: AcademicSessionCreate,
    db: CurrentTenantDB,
    _: Annotated[Access, guard("sessions.manage")],
) -> AcademicSession:
    _check_dates(body.starts_on, body.ends_on)
    if body.is_current:
        await _unset_current(db)
    row = (
        await db.session.execute(
            text(
                "INSERT INTO academic_sessions (name, starts_on, ends_on, is_current)"
                " VALUES (:name, :s, :e, :cur) ON CONFLICT DO NOTHING"
                " RETURNING id, name, starts_on, ends_on, is_current"
            ),
            {"name": body.name, "s": body.starts_on, "e": body.ends_on, "cur": body.is_current},
        )
    ).first()
    if row is None:
        raise HTTPException(status_code=409, detail="a session with this name already exists")
    return AcademicSession.model_validate(row._asdict())


@router.patch(
    "/academic-sessions/{session_id}",
    operation_id="updateAcademicSession",
    dependencies=[SHORT_LOCK_WAIT],
    responses=DENIED,
)
async def update_session(
    session_id: UUID,
    body: AcademicSessionUpdate,
    db: CurrentTenantDB,
    _: Annotated[Access, guard("sessions.manage")],
) -> AcademicSession:
    current = await _session(db, session_id)
    merged = {**current.model_dump(), **body.model_dump(exclude_none=True)}
    _check_dates(merged["starts_on"], merged["ends_on"])
    clash = (
        await db.session.execute(
            text("SELECT 1 FROM academic_sessions WHERE name = :n AND id <> :id"),
            {"n": merged["name"], "id": session_id},
        )
    ).first()
    if clash:
        raise HTTPException(status_code=409, detail="a session with this name already exists")
    await db.session.execute(
        text(
            "UPDATE academic_sessions SET name = :name, starts_on = :starts_on,"
            " ends_on = :ends_on WHERE id = :id"
        ),
        {**{k: merged[k] for k in ("name", "starts_on", "ends_on")}, "id": session_id},
    )
    return await _session(db, session_id)


@router.post(
    "/academic-sessions/{session_id}/set-current",
    operation_id="setCurrentAcademicSession",
    responses=DENIED,
)
async def set_current_session(
    session_id: UUID, db: CurrentTenantDB, _: Annotated[Access, guard("sessions.manage")]
) -> AcademicSession:
    await _session(db, session_id)
    await _unset_current(db)
    await db.session.execute(
        text("UPDATE academic_sessions SET is_current = true WHERE id = :id"), {"id": session_id}
    )
    return await _session(db, session_id)
