"""Schools: list/search, detail, onboarding, branding, suspend/reactivate (RULES R9.1-9.3)."""

import re
import secrets
from datetime import date, datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from app.core.colors import (
    DEFAULT_BACKGROUND_COLOR,
    DEFAULT_GRADIENT_COLOR,
    DEFAULT_PRIMARY_COLOR,
    DEFAULT_SUCCESS_COLOR,
    DEFAULT_WARNING_COLOR,
    Color,
)
from app.core.config import FEE_CHECK_STALE_HOURS
from app.core.logo import (
    MAX_BYTES as LOGO_MAX_BYTES,
)
from app.core.logo import (
    LogoError,
    delete_logo,
    fetch_logo,
    logo_meta,
    logo_response,
    process_logo,
    store_logo,
)
from app.core.modules import students_cap
from app.core.passwords import hash_password_async, password_problem
from app.core.rbac import grant_role, seed_system_roles
from app.platform.common import (
    ERRORS,
    RESERVED_NAMES,
    Host,
    LogoPath,
    Slug,
    not_found,
    tenant_row,
)
from app.platform.domains import (
    deployment_hosts,
    effective_base_domain,
    env_base_domain,
    load_settings,
    new_verification_token,
    pattern_host,
    validate_custom_domain_host,
)
from app.platform.plans import apply_plan
from app.platform.security import CurrentPlatformDB, PlatformDB

router = APIRouter(prefix="/platform/v1/schools", tags=["platform-schools"], responses=ERRORS)

SchoolStatus = Literal["trial", "active", "suspended"]
USERNAME_RE = re.compile(r"^[A-Za-z0-9._@-]{1,64}$")
# A slug shaped like a school code (fss01) would shadow that school's code
# link (?school=FSS01 forwards host fss01.<base>), so it is reserved (0075).
SCHOOL_CODE_SLUG_RE = re.compile(r"^fss[0-9]{2,}$")


class FeeCheckSummary(BaseModel):
    """The nightly fee integrity check, counts only: no student or payment data (R9)."""

    status: Literal["never", "ok", "mismatch", "failed"]  # of the latest run
    last_checked_at: datetime | None  # latest completed (ok / mismatch) run
    stale: bool  # none completed in the last 48 hours
    mismatch_count: int  # these three: of that completed run
    challans_checked: int
    payments_checked: int


class SchoolSummary(BaseModel):
    id: UUID
    slug: str
    school_code: str  # public code people type (FSS01, FSS02, ...; migration 0075)
    name: str
    status: SchoolStatus
    primary_host: str | None
    created_at: datetime
    branches_count: int
    users_count: int
    last_login_at: datetime | None  # latest login of any user of the school
    fee_check: FeeCheckSummary | None  # null: the fees module is off
    students_count: int  # active students, all branches
    students_cap: int | None  # the limit in force; null: none
    over_cap: bool  # more than the cap (the school is told already at the cap)


class SchoolList(BaseModel):
    items: list[SchoolSummary]
    total: int


class Branding(BaseModel):
    short_name: str
    logo_url: str | None  # console preview path for an uploaded logo, else legacy path
    has_logo: bool = False
    logo_content_type: str | None = None
    primary_color: str
    gradient_color: str
    background_color: str
    success_color: str
    warning_color: str
    primary_foreground_color: str
    show_powered_by: bool


class SchoolModule(BaseModel):
    module_key: str
    enabled: bool
    limits: dict[str, object]


class SchoolSubscription(BaseModel):
    plan_id: UUID
    plan_key: str
    plan_name: str
    status: str
    starts_on: date


class SchoolDetail(SchoolSummary):
    timezone: str
    domains: list[str]
    branding: Branding | None
    modules: list[SchoolModule]
    subscription: SchoolSubscription | None


class SchoolCreate(BaseModel):
    slug: Slug
    name: Annotated[str, Field(min_length=1, max_length=200)]
    host: Host | None = None  # default: <slug>.<school_base_domain>
    status: Literal["trial", "active"] = "trial"
    short_name: Annotated[str, Field(min_length=1, max_length=60)] | None = None
    primary_color: Color = DEFAULT_PRIMARY_COLOR
    gradient_color: Color = DEFAULT_GRADIENT_COLOR
    background_color: Color = DEFAULT_BACKGROUND_COLOR
    success_color: Color = DEFAULT_SUCCESS_COLOR
    warning_color: Color = DEFAULT_WARNING_COLOR
    primary_foreground_color: Color = "#ffffff"
    plan_id: UUID | None = None
    admin_username: Annotated[str, Field(pattern=USERNAME_RE.pattern)] = "admin"
    admin_email: Annotated[str, Field(max_length=254)] | None = None


class SchoolCreated(BaseModel):
    school: SchoolDetail
    admin_username: str
    temporary_password: str  # shown once; the admin must change it at first login
    # Non-fatal onboarding problems the Super Admin must see (e.g. the
    # school-code alias host already existed, so ?school=FSSnn will not
    # reach this school until that row is dealt with; 0075).
    warnings: list[str] = []


class BrandingUpdate(BaseModel):
    name: Annotated[str, Field(min_length=1, max_length=200)] | None = None
    short_name: Annotated[str, Field(min_length=1, max_length=60)] | None = None
    logo_url: LogoPath | None = None
    clear_logo: bool = False
    primary_color: Color | None = None
    gradient_color: Color | None = None
    background_color: Color | None = None
    success_color: Color | None = None
    warning_color: Color | None = None
    primary_foreground_color: Color | None = None
    show_powered_by: bool | None = None


class Reason(BaseModel):
    reason: Annotated[str, Field(min_length=3, max_length=500)]


# One statement for the list and the detail (id NULL = all schools); no string building.
_SUMMARY_SQL = (
    "SELECT t.id, t.slug, t.school_code, t.name, t.status, t.created_at, t.timezone,"
    " (SELECT d.host FROM tenant_domains d WHERE d.tenant_id = t.id AND d.is_primary"
    "  AND d.status = 'active'"
    "  ORDER BY d.host LIMIT 1) AS primary_host,"
    " (SELECT count(*) FROM branches b WHERE b.tenant_id = t.id) AS branches_count,"
    " (SELECT count(*) FROM users u WHERE u.tenant_id = t.id) AS users_count,"
    " (SELECT max(u.last_login_at) FROM users u WHERE u.tenant_id = t.id) AS last_login_at,"
    " (SELECT count(*) FROM students st WHERE st.tenant_id = t.id AND st.status = 'active')"
    "  AS students_count,"
    " (SELECT m.limits -> 'students_cap' FROM tenant_modules m"
    "  WHERE m.tenant_id = t.id AND m.module_key = 'students') AS students_cap"
    " FROM tenants t"
    " WHERE (CAST(:id AS uuid) IS NULL OR t.id = :id)"
    " AND (CAST(:pat AS text) IS NULL OR t.name ILIKE :pat OR t.slug ILIKE :pat"
    "      OR t.school_code ILIKE :pat)"
    " AND (CAST(:status AS text) IS NULL OR t.status = :status)"
    " ORDER BY t.created_at DESC, t.id LIMIT :limit OFFSET :offset"
)
_COUNT_SQL = (
    "SELECT count(*) FROM tenants t"
    " WHERE (CAST(:pat AS text) IS NULL OR t.name ILIKE :pat OR t.slug ILIKE :pat"
    "        OR t.school_code ILIKE :pat)"
    " AND (CAST(:status AS text) IS NULL OR t.status = :status)"
)
_NO_FILTER = {"pat": None, "status": None, "limit": 1, "offset": 0}


# fss_platform may read only these columns of the runs (migration 0015), never the findings.
_FEE_CHECKS_SQL = (
    "SELECT m.tenant_id, coalesce(l.status, 'never') AS status,"
    " d.finished_at AS last_checked_at,"
    " coalesce(d.finished_at < now() - make_interval(hours => :hours), true) AS stale,"
    " coalesce(d.mismatch_count, 0) AS mismatch_count,"
    " coalesce(d.challans_checked, 0) AS challans_checked,"
    " coalesce(d.payments_checked, 0) AS payments_checked"
    " FROM tenant_modules m"
    " LEFT JOIN LATERAL (SELECT r.status FROM fee_integrity_runs r"
    "   WHERE r.tenant_id = m.tenant_id ORDER BY r.started_at DESC LIMIT 1) l ON true"
    " LEFT JOIN LATERAL (SELECT r.finished_at, r.mismatch_count, r.challans_checked,"
    "   r.payments_checked FROM fee_integrity_runs r"
    "   WHERE r.tenant_id = m.tenant_id AND r.status <> 'failed'"
    "   ORDER BY r.started_at DESC LIMIT 1) d ON true"
    " WHERE m.module_key = 'fees' AND m.enabled AND m.tenant_id = ANY(:ids)"
)


async def _fee_checks(db: PlatformDB, ids: list[UUID]) -> dict[UUID, FeeCheckSummary]:
    rows = await db.session.execute(
        text(_FEE_CHECKS_SQL), {"ids": ids, "hours": FEE_CHECK_STALE_HOURS}
    )
    return {r.tenant_id: FeeCheckSummary.model_validate(r, from_attributes=True) for r in rows}


def _summary(row: Any) -> dict[str, Any]:
    data: dict[str, Any] = row._asdict()
    cap = students_cap(data["students_cap"])
    data.update(students_cap=cap, over_cap=cap is not None and data["students_count"] > cap)
    return data


async def school_detail(db: PlatformDB, tenant_id: UUID) -> SchoolDetail:
    s = db.session
    row = (await s.execute(text(_SUMMARY_SQL), {**_NO_FILTER, "id": tenant_id})).first()
    if row is None:
        raise not_found("school")
    domains = (
        await s.execute(
            text(
                "SELECT host FROM tenant_domains WHERE tenant_id = :id"
                " AND status = 'active' ORDER BY is_primary DESC, host"
            ),
            {"id": tenant_id},
        )
    ).scalars()
    brand = (
        await s.execute(
            text(
                "SELECT short_name, logo_key AS logo_url, primary_color, gradient_color,"
                " background_color, success_color, warning_color, primary_foreground_color,"
                " show_powered_by FROM tenant_branding WHERE tenant_id = :id"
            ),
            {"id": tenant_id},
        )
    ).first()
    modules = (
        await s.execute(
            text(
                "SELECT module_key, enabled, limits FROM tenant_modules"
                " WHERE tenant_id = :id ORDER BY module_key"
            ),
            {"id": tenant_id},
        )
    ).all()
    sub = (
        await s.execute(
            text(
                "SELECT p.id AS plan_id, p.key AS plan_key, p.name AS plan_name, x.status,"
                " x.starts_on FROM subscriptions x JOIN plans p ON p.id = x.plan_id"
                " WHERE x.tenant_id = :id AND x.status = 'active'"
            ),
            {"id": tenant_id},
        )
    ).first()
    branding = None
    if brand:
        meta = await logo_meta(s, tenant_id)
        fields = brand._asdict()
        if meta:  # preview through the console's own route (platform auth)
            fields["logo_url"] = f"/platform/schools/{tenant_id}/logo?v={meta.sha256[:16]}"
        branding = Branding(
            **fields,
            has_logo=meta is not None,
            logo_content_type=meta.content_type if meta else None,
        )
    return SchoolDetail(
        **_summary(row),
        fee_check=(await _fee_checks(db, [tenant_id])).get(tenant_id),
        domains=list(domains),
        branding=branding,
        modules=[SchoolModule(**m._asdict()) for m in modules],
        subscription=SchoolSubscription(**sub._asdict()) if sub else None,
    )


@router.get("", operation_id="listSchools")
async def list_schools(
    db: CurrentPlatformDB,
    q: Annotated[str | None, Query(max_length=100)] = None,
    status: SchoolStatus | None = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> SchoolList:
    pattern = None
    if q and q.strip():
        escaped = q.strip().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        pattern = f"%{escaped}%"
    params = {"pat": pattern, "status": status}
    total = (await db.session.execute(text(_COUNT_SQL), params)).scalar_one()
    rows = (
        await db.session.execute(
            text(_SUMMARY_SQL), {**params, "id": None, "limit": limit, "offset": offset}
        )
    ).all()
    checks = await _fee_checks(db, [r.id for r in rows])
    items = [SchoolSummary(**_summary(r), fee_check=checks.get(r.id)) for r in rows]
    return SchoolList(items=items, total=total)


@router.get("/{tenant_id}", operation_id="getSchool")
async def get_school(tenant_id: UUID, db: CurrentPlatformDB) -> SchoolDetail:
    return await school_detail(db, tenant_id)


def default_short_name(name: str) -> str:
    """Short name when onboarding leaves it blank: whole words up to 12
    characters, the length phone launchers show under the PWA icon without
    cutting mid-word. Defaulting to the full name made every long-named
    school's home-screen label and phone top bar truncate. Same rule as the
    web's pwaShortName (lib/branding/short-name.ts), which also repairs
    schools created before this default existed."""
    short = ""
    for word in name.split():
        candidate = f"{short} {word}" if short else word
        if len(candidate) > 12:
            break
        short = candidate
    return short or name.strip()[:12] or "School"


def _session_window(today: date) -> tuple[str, date, date]:
    """Pakistani school year: 1 April to 31 March."""
    start_year = today.year if today.month >= 4 else today.year - 1
    return (
        f"{start_year}-{str(start_year + 1)[2:]}",
        date(start_year, 4, 1),
        date(start_year + 1, 3, 31),
    )


@router.post("", status_code=201, operation_id="createSchool")
async def create_school(
    body: SchoolCreate, db: CurrentPlatformDB, response: Response
) -> SchoolCreated:
    """Onboard a school in one transaction: school, primary host, branding, Main Campus,
    system roles, current academic session, first admin (temporary password, must change)
    and, optionally, a plan with its modules. The temporary password is returned once."""
    s = db.session
    # Domain settings (Super Admin console) win over deployment env: with a
    # base domain set, the school's platform subdomain is created from the
    # pattern automatically. Without one, the env base domain keeps today's
    # behaviour (<slug>.<SCHOOL_BASE_DOMAIN>), so ?school= links and the
    # internal tenant-host forwarding keep working unchanged.
    domain_settings = await load_settings(s)
    env_base = env_base_domain()
    base = effective_base_domain(domain_settings)
    pattern = str(domain_settings["subdomain_pattern"])
    platform_host_for_slug = pattern_host(body.slug, base, pattern) if base else None
    env_host_for_slug = f"{body.slug}.{env_base}" if env_base else None
    host = body.host or platform_host_for_slug or env_host_for_slug or ""
    # An explicit host that is not this school's own platform subdomain
    # (settings pattern or env base) is a custom domain. It goes through the
    # same validator as add-custom and the same switch, and it is recorded
    # honestly as pending TXT proof — never stamped verified/active on the
    # Super Admin's say-so (security S1). The platform subdomain is created
    # active+primary either way, so the school is reachable at once; the
    # custom host serves only after verify + activate on its Domains card
    # (regenerate the token there to get the TXT record: the creation token
    # is deliberately shown nowhere).
    kind = "platform_subdomain" if host in {platform_host_for_slug, env_host_for_slug} else "custom"
    # Reserved before taken: an fssNN slug is refused 422 deterministically,
    # even when its derived host (fss01.<base>) already exists as another
    # school's code alias — that collision must not mask it as a 409.
    if body.slug in RESERVED_NAMES or SCHOOL_CODE_SLUG_RE.match(body.slug):
        raise HTTPException(status_code=422, detail="slug or host is reserved")
    taken = (
        await s.execute(
            text(
                "SELECT (SELECT count(*) FROM tenants WHERE slug = :slug) AS slugs,"
                " (SELECT count(*) FROM tenant_domains WHERE host = :host) AS hosts"
            ),
            {"slug": body.slug, "host": host},
        )
    ).one()
    if taken.slugs:
        raise HTTPException(status_code=409, detail="slug already in use")
    if taken.hosts:
        raise HTTPException(status_code=409, detail="host already in use")
    if kind == "custom":
        # Creation hosts keep the old strict rule (security L3): a reserved
        # first label is refused. Verified custom domains added later may
        # still be portal.<school>.com, where the school owns the namespace.
        host = validate_custom_domain_host(host, domain_settings, reserved_first_label=True)
        if not domain_settings["custom_domains_enabled"]:
            raise HTTPException(
                status_code=403,
                detail="custom domains are switched off in Domain settings",
            )
    tid: UUID = (await s.execute(text("SELECT uuidv7()"))).scalar_one()
    temp_password = secrets.token_urlsafe(12)
    if password_problem(temp_password, body.admin_username):
        temp_password = secrets.token_urlsafe(16)
    password_hash = await hash_password_async(temp_password)
    warnings: list[str] = []
    code_alias_host: str | None = None
    code_alias_created = False
    code_alias_conflict: dict[str, Any] | None = None
    await db.scope(tid)
    try:
        # school_code comes from the sequence default (FSS01, FSS02, ...; 0075).
        school_code: str = (
            await s.execute(
                text(
                    "INSERT INTO tenants (id, slug, name, status)"
                    " VALUES (:id, :slug, :name, :st) RETURNING school_code"
                ),
                {"id": tid, "slug": body.slug, "name": body.name, "st": body.status},
            )
        ).scalar_one()
        primary_host = host if kind == "platform_subdomain" else platform_host_for_slug
        if primary_host is None:
            primary_host = env_host_for_slug
        if primary_host:
            await s.execute(
                text(
                    "INSERT INTO tenant_domains (tenant_id, host, is_primary, kind,"
                    " status, activated_at) VALUES (:t, :h, true,"
                    " 'platform_subdomain', 'active', now())"
                ),
                {"t": tid, "h": primary_host},
            )
            # Code alias (active, non-primary) so typing the school code /
            # ?school=FSS02 reaches this school (0075). With a settings base
            # domain the alias is the pattern host of the code itself
            # (portal.fss02.<base> under portal.{slug}.{base} — NOT the
            # primary host with its first label swapped, which would mint
            # fss02.<slug>.<base>). With only the deployment env base, the
            # alias reuses the primary host's suffix, and only when that
            # host really is <slug>.<env base>: under a fixed-label pattern
            # with no settings base there is no honest env alias to mint.
            settings_base = domain_settings["base_domain"]
            if settings_base:
                code_alias_host = pattern_host(school_code.lower(), str(settings_base), pattern)
            elif primary_host.split(".", 1)[0] == body.slug and "." in primary_host:
                suffix = primary_host.split(".", 1)[1]
                code_alias_host = f"{school_code.lower()}.{suffix}"
            if code_alias_host is None:
                warnings.append(
                    f"School code link for {school_code} was not created: set a"
                    " platform base domain in Domain settings so the code host"
                    " can be derived from the subdomain pattern."
                )
            elif code_alias_host in deployment_hosts(domain_settings):
                # Never mint a school domain at the web/api/console host.
                code_alias_conflict = {
                    "host": code_alias_host,
                    "owner_tenant_id": None,
                    "status": "deployment_host",
                    "kind": None,
                }
                warnings.append(
                    f"School code link {code_alias_host} was not created: that"
                    " hostname is a deployment/platform host, so"
                    f" ?school={school_code} will not reach this school until"
                    " the deployment host or base domain is changed."
                )
            else:
                inserted = (
                    await s.execute(
                        text(
                            "INSERT INTO tenant_domains (tenant_id, host, is_primary,"
                            " kind, status, activated_at) VALUES (:t, :h, false,"
                            " 'platform_subdomain', 'active', now())"
                            " ON CONFLICT (host) DO NOTHING RETURNING host"
                        ),
                        {"t": tid, "h": code_alias_host},
                    )
                ).first()
                code_alias_created = inserted is not None
                if not code_alias_created:
                    # A pre-existing row at the alias host (e.g. a pre-0075
                    # fssNN slug host, or a disabled row) must not fail
                    # onboarding — but it DOES shadow the code link: an
                    # exact row decides routing first, so the pattern
                    # fallback does not apply (active = routes to its
                    # owner, disabled/pending = routes nowhere). Record
                    # who holds it and warn, never fail silently.
                    existing = (
                        await s.execute(
                            text(
                                "SELECT tenant_id, status, kind FROM tenant_domains WHERE host = :h"
                            ),
                            {"h": code_alias_host},
                        )
                    ).first()
                    code_alias_conflict = {
                        "host": code_alias_host,
                        "owner_tenant_id": str(existing.tenant_id) if existing else None,
                        "status": existing.status if existing else "unknown",
                        "kind": existing.kind if existing else None,
                    }
                    warnings.append(
                        f"School code link {code_alias_host} was not created:"
                        f" that hostname already exists as a"
                        f" {code_alias_conflict['status']} domain of another"
                        f" school, so ?school={school_code} will not reach"
                        " this school until that domain is removed."
                    )
        else:
            warnings.append(
                f"School code link for {school_code} was not created: no"
                " platform base domain is configured in Domain settings or"
                " deployment env."
            )
        if kind == "custom":
            _token, digest, expires_at = new_verification_token()  # shown nowhere
            await s.execute(
                text(
                    "INSERT INTO tenant_domains (tenant_id, host, is_primary, kind,"
                    " status, verification_token_hash, verification_expires_at)"
                    " VALUES (:t, :h, false, 'custom', 'pending', :hash, :exp)"
                ),
                {"t": tid, "h": host, "hash": digest, "exp": expires_at},
            )
        await s.execute(
            text(
                "INSERT INTO tenant_branding (tenant_id, short_name, primary_color,"
                " gradient_color, background_color, success_color, warning_color,"
                " primary_foreground_color) VALUES (:t, :n, :c, :g, :b, :ok, :warn, :f)"
            ),
            {
                "t": tid,
                "n": body.short_name or default_short_name(body.name),
                "c": body.primary_color,
                "g": body.gradient_color,
                "b": body.background_color,
                "ok": body.success_color,
                "warn": body.warning_color,
                "f": body.primary_foreground_color,
            },
        )
        await s.execute(
            text(
                "INSERT INTO branches (tenant_id, name, is_main) VALUES (:t, 'Main Campus', true)"
            ),
            {"t": tid},
        )
        await seed_system_roles(s)
        name, starts, ends = _session_window(date.today())
        await s.execute(
            text(
                "INSERT INTO academic_sessions (tenant_id, name, starts_on, ends_on, is_current)"
                " VALUES (:t, :n, :s, :e, true)"
            ),
            {"t": tid, "n": name, "s": starts, "e": ends},
        )
        admin_id: UUID = (
            await s.execute(
                text(
                    "INSERT INTO users (tenant_id, username, email, password_hash,"
                    " must_change_password) VALUES (:t, :u, :e, :h, true) RETURNING id"
                ),
                {"t": tid, "u": body.admin_username, "e": body.admin_email, "h": password_hash},
            )
        ).scalar_one()
        await grant_role(s, admin_id, "admin")
        plan_key: str | None = None
        if body.plan_id is not None:
            plan_key = await apply_plan(db, tid, body.plan_id)
    except IntegrityError as exc:
        raise HTTPException(status_code=409, detail="slug or host already in use") from exc
    await db.audit(
        "school.create",
        tenant_id=tid,
        target=body.slug,
        after={
            "slug": body.slug,
            "school_code": school_code,
            "name": body.name,
            "status": body.status,
            "host": host,
            "domain_kind": kind,
            "domain_status": "active" if kind == "platform_subdomain" else "pending",
            "domain_provenance": (
                "platform_subdomain"
                if kind == "platform_subdomain"
                else "super_admin_asserted_pending_txt"
            ),
            "plan": plan_key,
            "admin_username": body.admin_username,
            "code_alias_host": code_alias_host,
            "code_alias_created": code_alias_created,
            "code_alias_conflict": code_alias_conflict,
            "warnings": warnings,
        },
    )
    response.headers["Cache-Control"] = "no-store"
    return SchoolCreated(
        school=await school_detail(db, tid),
        admin_username=body.admin_username,
        temporary_password=temp_password,
        warnings=warnings,
    )


@router.patch("/{tenant_id}/branding", operation_id="updateSchoolBranding")
async def update_branding(
    tenant_id: UUID, body: BrandingUpdate, db: CurrentPlatformDB
) -> SchoolDetail:
    tenant = await tenant_row(db.session, tenant_id)
    await db.scope(tenant_id)
    before = (
        await db.session.execute(
            text(
                "SELECT short_name, logo_key, primary_color, gradient_color, background_color,"
                " success_color, warning_color, primary_foreground_color,"
                " show_powered_by FROM tenant_branding WHERE tenant_id = :t"
            ),
            {"t": tenant_id},
        )
    ).first()
    if before is None:
        raise not_found("branding")
    changes = body.model_dump(exclude_unset=True, exclude_none=True)
    if body.logo_url is not None and body.clear_logo:
        raise HTTPException(status_code=422, detail="logo_url and clear_logo are exclusive")
    merged = {
        "short_name": changes.get("short_name", before.short_name),
        "logo_key": None if body.clear_logo else changes.get("logo_url", before.logo_key),
        "primary_color": changes.get("primary_color", before.primary_color),
        "gradient_color": changes.get("gradient_color", before.gradient_color),
        "background_color": changes.get("background_color", before.background_color),
        "success_color": changes.get("success_color", before.success_color),
        "warning_color": changes.get("warning_color", before.warning_color),
        "primary_foreground_color": changes.get(
            "primary_foreground_color", before.primary_foreground_color
        ),
        "show_powered_by": changes.get("show_powered_by", before.show_powered_by),
    }
    await db.session.execute(
        text(
            "UPDATE tenant_branding SET short_name = :short_name, logo_key = :logo_key,"
            " primary_color = :primary_color, gradient_color = :gradient_color,"
            " background_color = :background_color, success_color = :success_color,"
            " warning_color = :warning_color,"
            " primary_foreground_color = :primary_foreground_color,"
            " show_powered_by = :show_powered_by WHERE tenant_id = :t"
        ),
        {**merged, "t": tenant_id},
    )
    if body.clear_logo or body.logo_url is not None:
        await delete_logo(db.session, tenant_id)
    new_name = changes.get("name")
    if new_name is not None:
        await db.session.execute(
            text("UPDATE tenants SET name = :n WHERE id = :t"), {"n": new_name, "t": tenant_id}
        )
    await db.audit(
        "school.branding",
        tenant_id=tenant_id,
        target=str(tenant["slug"]),
        before={**before._asdict(), "name": tenant["name"]},
        after={**merged, "name": new_name or tenant["name"]},
    )
    return await school_detail(db, tenant_id)


def _logo_audit(meta: Any) -> dict[str, Any] | None:
    if meta is None:
        return None
    return {
        "content_type": meta.content_type,
        "bytes": meta.bytes,
        "sha256": meta.sha256,
        "width": meta.width,
        "height": meta.height,
    }


@router.put("/{tenant_id}/branding/logo", operation_id="uploadSchoolLogo")
async def upload_school_logo(
    tenant_id: UUID, request: Request, db: CurrentPlatformDB
) -> SchoolDetail:
    """Upload/replace one school's logo from the Super Admin branding card
    (same validation as the school's own settings upload)."""
    tenant = await tenant_row(db.session, tenant_id)
    declared = request.headers.get("content-length", "")
    if declared.isdigit() and int(declared) > LOGO_MAX_BYTES:
        raise HTTPException(status_code=413, detail="the logo is too large: 512 KB at most")
    chunks = bytearray()
    async for chunk in request.stream():
        chunks += chunk
        if len(chunks) > LOGO_MAX_BYTES:
            raise HTTPException(status_code=413, detail="the logo is too large: 512 KB at most")
    try:
        processed = process_logo(bytes(chunks))
    except LogoError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    await db.scope(tenant_id)
    before = _logo_audit(await logo_meta(db.session, tenant_id))
    await store_logo(db.session, tenant_id, processed)
    await db.audit(
        "school.logo",
        tenant_id=tenant_id,
        target=str(tenant["slug"]),
        before=before,
        after={
            "content_type": processed.content_type,
            "bytes": len(processed.data),
            "sha256": processed.sha256,
            "width": processed.width,
            "height": processed.height,
        },
    )
    return await school_detail(db, tenant_id)


@router.delete("/{tenant_id}/branding/logo", operation_id="removeSchoolLogo")
async def remove_school_logo(tenant_id: UUID, db: CurrentPlatformDB) -> SchoolDetail:
    """Remove one school's uploaded logo; its monogram fallback takes over."""
    tenant = await tenant_row(db.session, tenant_id)
    await db.scope(tenant_id)
    before = _logo_audit(await logo_meta(db.session, tenant_id))
    if await delete_logo(db.session, tenant_id):
        await db.audit(
            "school.logo_remove",
            tenant_id=tenant_id,
            target=str(tenant["slug"]),
            before=before,
            after=None,
        )
    return await school_detail(db, tenant_id)


@router.get("/{tenant_id}/branding/logo", operation_id="getSchoolLogo")
async def get_school_logo(tenant_id: UUID, request: Request, db: CurrentPlatformDB) -> Response:
    """The uploaded logo bytes for the console preview (super admin only)."""
    await tenant_row(db.session, tenant_id)
    row = await fetch_logo(db.session, tenant_id)
    if row is None:
        raise not_found("logo")
    return logo_response(
        bytes(row.data),
        row.content_type,
        row.sha256,
        versioned="v" in request.query_params,
        if_none_match=request.headers.get("if-none-match"),
    )


async def _set_status(
    db: PlatformDB, tenant_id: UUID, new: str, allowed_from: set[str], action: str, reason: str
) -> SchoolDetail:
    tenant = await tenant_row(db.session, tenant_id)
    if tenant["status"] not in allowed_from:
        raise HTTPException(status_code=409, detail=f"school is {tenant['status']}")
    await db.scope(tenant_id)
    await db.session.execute(
        text("UPDATE tenants SET status = :st WHERE id = :t"), {"st": new, "t": tenant_id}
    )
    await db.audit(
        action,
        tenant_id=tenant_id,
        target=str(tenant["slug"]),
        before={"status": tenant["status"]},
        after={"status": new},
        reason=reason,
    )
    return await school_detail(db, tenant_id)


@router.post("/{tenant_id}/suspend", operation_id="suspendSchool")
async def suspend_school(tenant_id: UUID, body: Reason, db: CurrentPlatformDB) -> SchoolDetail:
    """Logins, refresh and every existing access token of the school stop working at once
    (the school API refuses a suspended school's host). Data is kept."""
    return await _set_status(
        db, tenant_id, "suspended", {"trial", "active"}, "school.suspend", body.reason
    )


@router.post("/{tenant_id}/reactivate", operation_id="reactivateSchool")
async def reactivate_school(tenant_id: UUID, body: Reason, db: CurrentPlatformDB) -> SchoolDetail:
    return await _set_status(
        db, tenant_id, "active", {"suspended"}, "school.reactivate", body.reason
    )
