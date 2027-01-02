"""School domains: platform domain settings + per-school custom domains (R9).

Owner decision 2026-12-28: everything domain/deployment related is managed
dynamically from the Super Admin console.

- Domain settings (`platform_settings` singleton): platform base domain
  (e.g. fslms.com), subdomain pattern ({slug}.{base}), custom-domain switch,
  and display-only deployment fields (hosting provider label, web/api/admin
  hosts, deployment/SSL status + notes). NO secrets are stored or returned;
  credentials stay in deployment env. Setting a base domain backfills an
  platform-subdomain row for every existing school (active, or disabled
  when the school has no active domain — a base change never resurrects a
  taken-offline school); new schools get theirs automatically at creation
  (schools.py). Old hosts keep working.
- Custom domains (fatimaschool.com, portal.fatimaschool.com): added as
  `pending` with a one-time verification token (sha256 hash stored, token
  shown once), proven by a DNS TXT record at `_fss-verify.<host>`, then
  explicitly activated. Only `active` rows route (resolve_tenant, migration
  0045): pending/verified/disabled never serve a school, so claiming a
  hostname proves nothing until DNS control is shown. Hostnames are globally
  unique, the platform namespaces (settings base domain AND deployment env
  base domain, each with its subdomains, plus deployment/platform hosts,
  shared-hosting/public-suffix apexes) cannot be claimed as a custom domain
  through add-custom or school creation (one shared validator), and every
  change is platform-audited.

Actual DNS records, hosting domain attach (e.g. Vercel) and SSL issuance are
owner steps when a domain is bought: docs/domains-runbook.md. The API only
generates the exact records to create.
"""

import hashlib
import hmac
import ipaddress
import re
import secrets
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.ratelimit import FixedWindowLimiter
from app.platform import domain_dns
from app.platform.common import ERRORS, RESERVED_NAMES, not_found, tenant_row
from app.platform.config import get_platform_settings
from app.platform.security import CurrentPlatformDB, PlatformDB

settings_router = APIRouter(
    prefix="/platform/v1/settings", tags=["platform-domains"], responses=ERRORS
)
domains_router = APIRouter(
    prefix="/platform/v1/schools/{tenant_id}/domains",
    tags=["platform-domains"],
    responses=ERRORS,
)

DomainKind = Literal["platform_subdomain", "custom"]
DomainStatus = Literal["pending", "verified", "active", "disabled"]
DeploymentStatus = Literal[
    "not_configured", "dns_pending", "hosting_pending", "ssl_pending", "live", "attention"
]
SslStatus = Literal["not_configured", "pending", "active", "attention"]

TOKEN_TTL_DAYS = 7
TXT_PREFIX = "fss-verify="
# Verify does a real DNS lookup: brake repeated checks per admin+domain.
VERIFY_LIMITER = FixedWindowLimiter(limit=10, window_seconds=60)

_LABEL_RE = re.compile(r"^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$")
# Suffixes nobody may claim as a school custom domain: private/reserved TLDs
# and shared-hosting namespaces where a hostname is not the school's to prove
# (the platform's own deployment hosts live there, e.g. *.vercel.app).
_BLOCKED_SUFFIXES = (
    ".localhost",
    ".local",
    ".internal",
    ".home",
    ".lan",
    ".invalid",
    ".test",
    ".example",
    ".onion",
    ".vercel.app",
    ".netlify.app",
    ".github.io",
    ".herokuapp.com",
    ".railway.app",
    ".onrender.com",
    ".fly.dev",
    ".pages.dev",
    ".workers.dev",
    ".amazonaws.com",
    ".azurewebsites.net",
)
# Two-label public suffixes: the registrable domain is three labels
# (school.edu.pk), so that is the apex for DNS advice, and the suffix itself
# (edu.pk, co.uk) belongs to nobody a school could prove control of. A small
# curated list, not the full public suffix list (security S2).
_TWO_LABEL_SUFFIXES = frozenset(
    {
        "co.uk", "ac.uk", "org.uk", "me.uk", "net.uk",
        "com.pk", "edu.pk", "gov.pk", "org.pk", "net.pk", "ac.pk",
        "com.au", "net.au", "org.au", "edu.au", "co.nz", "org.nz", "ac.nz",
        "co.in", "com.in", "org.in", "ac.in", "edu.in", "gov.in",
        "com.bd", "edu.bd", "gov.bd", "com.np", "edu.np", "com.lk", "edu.lk", "ac.lk",
        "com.sg", "com.my", "co.id", "com.ph", "com.vn", "com.th", "ac.th",
        "com.cn", "com.tw", "com.hk", "co.jp", "co.kr", "co.il",
        "com.br", "com.mx", "com.ar", "com.co", "com.pe", "com.ve", "com.tr",
        "com.eg", "com.sa", "com.ae", "com.qa", "com.kw", "co.za", "com.ng", "co.ke",
    }
)  # fmt: skip
# Apexes of the blocked suffixes (vercel.app, github.io, ...): the suffix
# check alone lets the apex itself through, and as a base domain it would
# claim slug.<shared-host> names in a namespace the platform does not own.
_BLOCKED_APEXES = frozenset(suffix[1:] for suffix in _BLOCKED_SUFFIXES)

# ---- hostname validation / normalisation ----


def normalize_hostname(
    raw: str, *, allow_single_label: bool = False, allow_shared_suffix: bool = False
) -> str:
    """A canonical hostname (lowercase IDNA/punycode) or ValueError with why.

    Accepts a unicode name (münchen.example -> xn--mnchen-3ya.example) and
    stores only the ASCII form, so look-alike unicode claims collide with
    the punycode row instead of bypassing the global unique key.
    """
    value = raw.strip().lower().rstrip(".")
    if not value or len(value) > 320:
        raise ValueError("host must be a plain DNS name (no scheme, port or path)")
    if any(c in value for c in " /:@_\\*?#[]") or ".." in value:
        raise ValueError("host must be a plain DNS name (no scheme, port or path)")
    try:
        ipaddress.ip_address(value)
    except ValueError:
        pass
    else:
        raise ValueError("host must be a DNS name, not an IP address")
    labels: list[str] = []
    for label in value.split("."):
        try:
            ascii_label = label.encode("idna").decode("ascii")
            if ascii_label.startswith("xn--"):
                ascii_label.encode("ascii").decode("idna")  # must round-trip
        except (UnicodeError, ValueError) as exc:
            raise ValueError(f"host label {label!r} is not a valid DNS label") from exc
        if not _LABEL_RE.fullmatch(ascii_label):
            raise ValueError("host must be a plain DNS name (no scheme, port or path)")
        labels.append(ascii_label)
    host = ".".join(labels)
    if len(host) > 253:
        raise ValueError("host is too long (253 characters at most)")
    if len(labels) < 2 and not allow_single_label:
        raise ValueError("host must be a full domain name such as portal.school.com")
    if labels[-1].isdigit():
        raise ValueError("host must end in a domain suffix, not a number")
    if not allow_shared_suffix and (
        host == "localhost"
        or host.endswith(_BLOCKED_SUFFIXES)
        or host in _BLOCKED_APEXES  # vercel.app itself, not only *.vercel.app
        or host in _TWO_LABEL_SUFFIXES  # edu.pk / co.uk: a public suffix, not a domain
    ):
        raise ValueError("that hostname is reserved and cannot be a school domain")
    return host


def validate_pattern(pattern: str) -> str:
    """A subdomain pattern: {slug} as one label, {base} last, plain labels else."""
    value = pattern.strip().lower()
    labels = value.split(".")
    if (
        len(labels) < 2
        or len(labels) > 5
        or labels[-1] != "{base}"
        or labels.count("{slug}") != 1
        or any(
            label not in ("{slug}", "{base}") and not _LABEL_RE.fullmatch(label) for label in labels
        )
    ):
        raise ValueError("pattern must look like {slug}.{base} (one {slug} label, {base} last)")
    return value


def pattern_host(slug: str, base_domain: str, pattern: str) -> str:
    return pattern.replace("{slug}", slug).replace("{base}", base_domain)


def _is_apex(host: str) -> bool:
    labels = host.split(".")
    if len(labels) <= 2:
        return True
    return len(labels) == 3 and ".".join(labels[1:]) in _TWO_LABEL_SUFFIXES


# ---- schemas ----


class DomainSettingsUpdate(BaseModel):
    base_domain: Annotated[str, Field(max_length=320)] | None = None
    subdomain_pattern: Annotated[str, Field(max_length=120)] = "{slug}.{base}"
    custom_domains_enabled: bool = False
    hosting_provider: Annotated[str, Field(max_length=80)] | None = None
    web_host: Annotated[str, Field(max_length=320)] | None = None
    api_host: Annotated[str, Field(max_length=320)] | None = None
    admin_host: Annotated[str, Field(max_length=320)] | None = None
    deployment_status: DeploymentStatus = "not_configured"
    ssl_status: SslStatus = "not_configured"
    deployment_notes: Annotated[str, Field(max_length=1000)] | None = None
    ssl_notes: Annotated[str, Field(max_length=1000)] | None = None


class DomainSettings(DomainSettingsUpdate):
    # Read-only context so the console can show what deployment env says and
    # what is actually in force. Env values are hostnames, never secrets.
    env_school_base_domain: str
    env_platform_host: str | None
    effective_base_domain: str | None
    base_domain_source: Literal["settings", "env", "none"]
    example_school_host: str | None  # pattern applied to a sample slug
    wildcard_host: str | None  # DNS record the owner creates for subdomains
    guidance: list[str]
    backfilled_domains: int = 0  # rows created by the PUT that returned this
    updated_at: datetime | None = None


class SchoolDomain(BaseModel):
    id: UUID
    tenant_id: UUID
    host: str
    kind: DomainKind
    status: DomainStatus
    is_primary: bool
    verified_at: datetime | None
    activated_at: datetime | None
    verification_expires_at: datetime | None
    last_checked_at: datetime | None
    verification_error: str | None
    created_at: datetime
    updated_at: datetime
    url: str


class DomainList(BaseModel):
    items: list[SchoolDomain]
    base_domain: str | None  # effective platform base (settings or env)
    base_domain_configured: bool  # set in settings (not only env)
    platform_subdomain_host: str | None  # this school's pattern host, if any
    custom_domains_enabled: bool


class CustomDomainCreate(BaseModel):
    host: Annotated[str, Field(min_length=1, max_length=320)]


class DnsRecord(BaseModel):
    type: str
    name: str
    value: str
    purpose: str


class VerificationInstructions(BaseModel):
    # The token is returned exactly once (create / regenerate); only its
    # sha256 hash is stored, so it can never be shown again.
    token: str
    txt_name: str
    txt_value: str
    expires_at: datetime
    records: list[DnsRecord]
    notes: list[str]


class DomainWithVerification(BaseModel):
    domain: SchoolDomain
    verification: VerificationInstructions


class VerifyResult(BaseModel):
    domain: SchoolDomain
    verified: bool
    error: str | None


class ReasonBody(BaseModel):
    reason: Annotated[str, Field(max_length=500)] | None = None


# ---- settings helpers ----


async def load_settings(session: AsyncSession) -> dict[str, Any]:
    row = (
        await session.execute(
            text(
                "SELECT base_domain, subdomain_pattern, custom_domains_enabled,"
                " hosting_provider, web_host, api_host, admin_host, deployment_status,"
                " ssl_status, deployment_notes, ssl_notes, updated_at"
                " FROM platform_settings WHERE id = 1"
            )
        )
    ).first()
    if row is None:  # migration seeds it; stay safe if it was removed by hand
        return {
            "base_domain": None,
            "subdomain_pattern": "{slug}.{base}",
            "custom_domains_enabled": False,
            "hosting_provider": None,
            "web_host": None,
            "api_host": None,
            "admin_host": None,
            "deployment_status": "not_configured",
            "ssl_status": "not_configured",
            "deployment_notes": None,
            "ssl_notes": None,
            "updated_at": None,
        }
    return dict(row._asdict())


def env_base_domain() -> str:
    return get_platform_settings().school_base_domain.strip().lower().rstrip(".")


def env_platform_host() -> str | None:
    host = get_platform_settings().platform_host.strip().lower().rstrip(".")
    return host or None


def effective_base_domain(settings: dict[str, Any]) -> str | None:
    """Settings base domain wins; deployment env is the fallback (live today)."""
    return settings["base_domain"] or (env_base_domain() or None)


def deployment_hosts(settings: dict[str, Any]) -> set[str]:
    """Hosts that serve the platform itself; never a school domain (S1/S2)."""
    return {
        host
        for host in (
            settings["web_host"],
            settings["api_host"],
            settings["admin_host"],
            env_platform_host(),
        )
        if host
    }


def validate_custom_domain_host(
    raw: str, settings: dict[str, Any], *, reserved_first_label: bool = False
) -> str:
    """The one custom-host gate, shared by add-custom and school creation (S1).

    Normalises the hostname (IDNA, no IP/single-label/shared-hosting or
    public-suffix apex) and refuses the platform's own namespaces: the
    settings base domain AND the deployment env base domain (the host
    `?school=` forwarding derives), plus every deployment/platform host.
    School creation additionally keeps its stricter reserved-first-label
    rule (security L3); a verified custom domain may be portal.<school>.com.
    Raises HTTPException 422, like the settings host cleaning.
    """
    try:
        host = normalize_hostname(raw)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    if host in deployment_hosts(settings):
        raise HTTPException(status_code=422, detail="that hostname is reserved")
    for namespace in {settings["base_domain"], env_base_domain()}:
        if namespace and (host == namespace or host.endswith(f".{namespace}")):
            raise HTTPException(
                status_code=422,
                detail="hostnames under the platform base domain are school"
                " subdomains, not custom domains",
            )
    if reserved_first_label and host.split(".")[0] in RESERVED_NAMES:
        raise HTTPException(status_code=422, detail="that hostname is reserved")
    return host


def _settings_view(settings: dict[str, Any], backfilled: int = 0) -> DomainSettings:
    env_base = env_base_domain()
    base = settings["base_domain"]
    effective = effective_base_domain(settings)
    guidance = [
        "Existing school links (?school=<slug>) and current hosts keep working"
        " whatever is set here.",
        "Keep SCHOOL_BASE_DOMAIN (web + platform API env) in sync with the base"
        " domain once it is bought; the settings value wins for new schools.",
    ]
    if base:
        guidance.append(
            f"Owner DNS step: point *.{base} (wildcard) at the web host in your"
            " hosting provider and attach the wildcard domain there for SSL;"
            " see docs/domains-runbook.md."
        )
    else:
        guidance.append(
            "No platform base domain is set yet: new schools use the deployment"
            " env base domain. Set one here when the domain is bought."
        )
    if not settings["custom_domains_enabled"]:
        guidance.append("Custom school domains are switched off.")
    return DomainSettings(
        **{k: settings[k] for k in DomainSettingsUpdate.model_fields},
        env_school_base_domain=env_base,
        env_platform_host=env_platform_host(),
        effective_base_domain=effective,
        base_domain_source="settings" if base else ("env" if env_base else "none"),
        example_school_host=(
            pattern_host("fatimaschool", effective, settings["subdomain_pattern"])
            if effective
            else None
        ),
        wildcard_host=f"*.{base}" if base else None,
        guidance=guidance,
        backfilled_domains=backfilled,
        updated_at=settings["updated_at"],
    )


def _clean_text(value: str | None) -> str | None:
    cleaned = (value or "").strip()
    return cleaned or None


def _clean_host(value: str | None, field: str, **kwargs: bool) -> str | None:
    cleaned = _clean_text(value)
    if cleaned is None:
        return None
    try:
        return normalize_hostname(cleaned, **kwargs)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=f"{field}: {exc}") from exc


@settings_router.get("/domains", operation_id="getDomainSettings")
async def get_domain_settings(db: CurrentPlatformDB) -> DomainSettings:
    return _settings_view(await load_settings(db.session))


@settings_router.put("/domains", operation_id="updateDomainSettings")
async def update_domain_settings(
    body: DomainSettingsUpdate, db: CurrentPlatformDB
) -> DomainSettings:
    """Replace the domain/deployment settings (audited, no secrets accepted).

    Setting/changing the base domain backfills a platform-subdomain row
    for every school that has none for the new pattern host (disabled when
    the school has no active domain, so it stays offline); previous hosts
    stay as they are, so no existing link breaks.
    """
    try:
        pattern = validate_pattern(body.subdomain_pattern)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    base = _clean_host(body.base_domain, "base_domain", allow_single_label=True)
    if base is not None and base != "localhost" and "." not in base:
        raise HTTPException(
            status_code=422, detail="base_domain must be a full domain such as fslms.com"
        )
    if base is not None and base.split(".")[0] in RESERVED_NAMES and "." in base:
        # e.g. admin.fslms.com as the base would put schools under the console.
        raise HTTPException(status_code=422, detail="base_domain label is reserved")
    web_host = _clean_host(body.web_host, "web_host", allow_shared_suffix=True)
    api_host = _clean_host(body.api_host, "api_host", allow_shared_suffix=True)
    admin_host = _clean_host(body.admin_host, "admin_host", allow_shared_suffix=True)
    named = {
        "base_domain": base,
        "web_host": web_host,
        "api_host": api_host,
        "admin_host": admin_host,
        "env_platform_host": env_platform_host(),
    }
    seen: dict[str, str] = {}
    for field, host in named.items():
        if host is None:
            continue
        if host in seen:
            raise HTTPException(status_code=422, detail=f"{field} must differ from {seen[host]}")
        seen[host] = field
    if base and len(pattern) - 12 + 63 + len(base) > 253:
        raise HTTPException(status_code=422, detail="pattern + base domain is too long")

    s = db.session
    before = await load_settings(s)
    owners = {
        r.host: r.tenant_id
        for r in (await s.execute(text("SELECT host, tenant_id FROM tenant_domains"))).all()
    }
    # A deployment host that is already a school domain would serve that
    # school as the platform web/api/console host (S2, inverse direction).
    for field, host in (("web_host", web_host), ("api_host", api_host), ("admin_host", admin_host)):
        if host is not None and host in owners:
            raise HTTPException(status_code=409, detail=f"{field} is already a school domain")
    if base:
        if base in owners:
            raise HTTPException(status_code=409, detail="base_domain is already a school domain")
        # The pattern host of every school must be free or already that
        # school's: another school holding it would shadow the subdomain.
        # It must also never be a deployment/platform host, or backfill
        # would make the console/web host a school domain (S2). The school
        # CODE pattern host (fss01.<base>, from ?school=FSS01; 0075) gets
        # exactly the same checks: an exact row owned by another school
        # (active routes there, disabled blocks) or a deployment host at
        # that name would silently shadow the code link, because the
        # pattern fallback only runs when no exact row exists.
        platform_hosts = {
            host for host in (web_host, api_host, admin_host, env_platform_host()) if host
        }
        tenants = (await s.execute(text("SELECT id, slug, school_code FROM tenants"))).all()
        pattern_owners: dict[str, UUID] = {}
        for tenant in tenants:
            hosts = {
                pattern_host(tenant.slug, base, pattern),
                pattern_host(tenant.school_code.lower(), base, pattern),
            }
            for host in hosts:
                if host in platform_hosts:
                    raise HTTPException(
                        status_code=409,
                        detail=f"{host} is a deployment/platform host",
                    )
                owner = owners.get(host)
                if owner is not None and owner != tenant.id:
                    raise HTTPException(
                        status_code=409,
                        detail=f"{host} already belongs to another school",
                    )
                # A pre-0075 fssNN slug of one school and the code host of
                # another are the same hostname: slug wins in the resolver,
                # so the code link would be shadowed even with no row yet.
                other = pattern_owners.setdefault(host, tenant.id)
                if other != tenant.id:
                    raise HTTPException(
                        status_code=409,
                        detail=f"{host} is the slug host of one school and the"
                        " school-code host of another",
                    )
    values: dict[str, Any] = {
        "base_domain": base,
        "subdomain_pattern": pattern,
        "custom_domains_enabled": body.custom_domains_enabled,
        "hosting_provider": _clean_text(body.hosting_provider),
        "web_host": web_host,
        "api_host": api_host,
        "admin_host": admin_host,
        "deployment_status": body.deployment_status,
        "ssl_status": body.ssl_status,
        "deployment_notes": _clean_text(body.deployment_notes),
        "ssl_notes": _clean_text(body.ssl_notes),
    }
    await s.execute(
        text(
            "INSERT INTO platform_settings (id, base_domain, subdomain_pattern,"
            " custom_domains_enabled, hosting_provider, web_host, api_host,"
            " admin_host, deployment_status, ssl_status, deployment_notes, ssl_notes)"
            " VALUES (1, :base_domain, :subdomain_pattern, :custom_domains_enabled,"
            " :hosting_provider, :web_host, :api_host, :admin_host,"
            " :deployment_status, :ssl_status, :deployment_notes, :ssl_notes)"
            " ON CONFLICT (id) DO UPDATE SET base_domain = EXCLUDED.base_domain,"
            " subdomain_pattern = EXCLUDED.subdomain_pattern,"
            " custom_domains_enabled = EXCLUDED.custom_domains_enabled,"
            " hosting_provider = EXCLUDED.hosting_provider,"
            " web_host = EXCLUDED.web_host, api_host = EXCLUDED.api_host,"
            " admin_host = EXCLUDED.admin_host,"
            " deployment_status = EXCLUDED.deployment_status,"
            " ssl_status = EXCLUDED.ssl_status,"
            " deployment_notes = EXCLUDED.deployment_notes,"
            " ssl_notes = EXCLUDED.ssl_notes"
        ),
        values,
    )
    backfilled = 0
    if base:
        tenants = (await s.execute(text("SELECT id, slug FROM tenants ORDER BY slug"))).all()
        for tenant in tenants:
            host = pattern_host(tenant.slug, base, pattern)
            counts = (
                await s.execute(
                    text(
                        "SELECT count(*) FILTER (WHERE host = :h) AS pattern_rows,"
                        " count(*) FILTER (WHERE is_primary) AS primaries,"
                        " count(*) AS rows,"
                        " count(*) FILTER (WHERE status = 'active') AS active_rows"
                        " FROM tenant_domains WHERE tenant_id = :t"
                    ),
                    {"t": tenant.id, "h": host},
                )
            ).one()
            if counts.pattern_rows:
                continue
            # A school with domain rows but none active was taken offline:
            # the new pattern host stays disabled (and blocks the pattern
            # fallback) instead of resurrecting it on the new base (S3).
            status = "active" if counts.rows == 0 or counts.active_rows else "disabled"
            await db.scope(tenant.id)
            await s.execute(
                text(
                    "INSERT INTO tenant_domains (tenant_id, host, kind, status,"
                    " is_primary, activated_at) VALUES (:t, :h,"
                    " 'platform_subdomain', :status, :p,"
                    " CASE WHEN :status = 'active' THEN now() END)"
                ),
                {
                    "t": tenant.id,
                    "h": host,
                    "status": status,
                    "p": status == "active" and not counts.primaries,
                },
            )
            backfilled += 1
        await db.scope(None)
    await db.audit(
        "domain.settings",
        target=base or "(no base domain)",
        before={k: before[k] for k in values},
        after={**values, "backfilled_domains": backfilled},
    )
    return _settings_view(await load_settings(s), backfilled=backfilled)


# ---- school domain helpers ----


def _domain_view(row: Any) -> SchoolDomain:
    data = dict(row._asdict()) if hasattr(row, "_asdict") else dict(row)
    scheme = "http" if data["host"].endswith(".localhost") else "https"
    return SchoolDomain(**data, url=f"{scheme}://{data['host']}")


async def _domain_list(db: PlatformDB, tenant_id: UUID) -> DomainList:
    tenant = await tenant_row(db.session, tenant_id)
    settings = await load_settings(db.session)
    rows = (
        await db.session.execute(
            text(
                "SELECT id, tenant_id, host, kind, status, is_primary, verified_at,"
                " activated_at, verification_expires_at, last_checked_at,"
                " verification_error, created_at, updated_at"
                " FROM tenant_domains WHERE tenant_id = :t"
                " ORDER BY is_primary DESC, kind, host"
            ),
            {"t": tenant_id},
        )
    ).all()
    effective = effective_base_domain(settings)
    return DomainList(
        items=[_domain_view(r) for r in rows],
        base_domain=effective,
        base_domain_configured=settings["base_domain"] is not None,
        platform_subdomain_host=(
            pattern_host(str(tenant["slug"]), effective, settings["subdomain_pattern"])
            if effective
            else None
        ),
        custom_domains_enabled=settings["custom_domains_enabled"],
    )


async def _domain_row(db: PlatformDB, tenant_id: UUID, domain_id: UUID) -> Any:
    row = (
        await db.session.execute(
            text(
                "SELECT id, tenant_id, host, kind, status, is_primary, verified_at,"
                " activated_at, verification_expires_at, last_checked_at,"
                " verification_error, created_at, updated_at, verification_token_hash"
                " FROM tenant_domains WHERE id = :id AND tenant_id = :t"
            ),
            {"id": domain_id, "t": tenant_id},
        )
    ).first()
    if row is None:  # another school's domain is simply not found here
        raise not_found("domain")
    return row


def _instructions(
    host: str, token: str, expires_at: datetime, target: str | None
) -> VerificationInstructions:
    txt_name = f"_fss-verify.{host}"
    txt_value = f"{TXT_PREFIX}{token}"
    records = [
        DnsRecord(
            type="TXT",
            name=txt_name,
            value=txt_value,
            purpose="Prove the school controls this domain (ownership check).",
        )
    ]
    routing_target = target or "the platform web host (set it in Domain settings)"
    if _is_apex(host):
        records.append(
            DnsRecord(
                type="ALIAS/ANAME",
                name="@",
                value=routing_target,
                purpose="Point the domain itself at the school portal. If the DNS"
                " provider has no ALIAS/ANAME, use the A records your hosting"
                " provider shows for this domain instead (a CNAME cannot sit"
                " at the apex).",
            )
        )
    else:
        records.append(
            DnsRecord(
                type="CNAME",
                name=host,
                value=routing_target,
                purpose="Point this hostname at the school portal.",
            )
        )
    return VerificationInstructions(
        token=token,
        txt_name=txt_name,
        txt_value=txt_value,
        expires_at=expires_at,
        records=records,
        notes=[
            "Add the TXT record first, then press Verify here. The token is"
            " shown once and expires; regenerate it if it is lost.",
            "Attach the domain in the hosting provider (e.g. Vercel) so SSL is"
            " issued, then activate it here. Until activation the domain does"
            " not serve the school.",
        ],
    )


def new_verification_token() -> tuple[str, str, datetime]:
    token = secrets.token_urlsafe(32)
    digest = hashlib.sha256(token.encode()).hexdigest()
    return token, digest, datetime.now(UTC) + timedelta(days=TOKEN_TTL_DAYS)


def _routing_target(settings: dict[str, Any], slug: str) -> str | None:
    if settings["web_host"]:
        return str(settings["web_host"])
    effective = effective_base_domain(settings)
    if effective:
        return pattern_host(slug, effective, settings["subdomain_pattern"])
    return None


async def _promote_primary(db: PlatformDB, tenant_id: UUID) -> None:
    """Keep exactly one primary while any active domain remains."""
    await db.session.execute(
        text(
            "UPDATE tenant_domains SET is_primary = true WHERE id = ("
            " SELECT id FROM tenant_domains WHERE tenant_id = :t AND status = 'active'"
            " ORDER BY (kind = 'platform_subdomain') DESC, created_at, id LIMIT 1)"
            " AND NOT EXISTS (SELECT 1 FROM tenant_domains"
            "  WHERE tenant_id = :t AND is_primary)"
        ),
        {"t": tenant_id},
    )


@domains_router.get("", operation_id="listSchoolDomains")
async def list_school_domains(tenant_id: UUID, db: CurrentPlatformDB) -> DomainList:
    return await _domain_list(db, tenant_id)


@domains_router.post("/custom", status_code=201, operation_id="addCustomDomain")
async def add_custom_domain(
    tenant_id: UUID, body: CustomDomainCreate, db: CurrentPlatformDB, response: Response
) -> DomainWithVerification:
    tenant = await tenant_row(db.session, tenant_id)
    settings = await load_settings(db.session)
    if not settings["custom_domains_enabled"]:
        raise HTTPException(
            status_code=403, detail="custom domains are switched off in Domain settings"
        )
    # Shared with school creation: settings AND env base namespaces plus
    # deployment/platform hosts can never be claimed as a custom domain.
    host = validate_custom_domain_host(body.host, settings)
    taken = (
        await db.session.execute(
            text("SELECT count(*) FROM tenant_domains WHERE host = :h"), {"h": host}
        )
    ).scalar_one()
    if taken:
        raise HTTPException(status_code=409, detail="domain already in use")
    token, digest, expires_at = new_verification_token()
    await db.scope(tenant_id)
    try:
        row = (
            await db.session.execute(
                text(
                    "INSERT INTO tenant_domains (tenant_id, host, kind, status,"
                    " verification_token_hash, verification_expires_at)"
                    " VALUES (:t, :h, 'custom', 'pending', :hash, :exp)"
                    " RETURNING id, tenant_id, host, kind, status, is_primary, verified_at,"
                    " activated_at, verification_expires_at, last_checked_at,"
                    " verification_error, created_at, updated_at"
                ),
                {"t": tenant_id, "h": host, "hash": digest, "exp": expires_at},
            )
        ).one()
    except IntegrityError as exc:
        raise HTTPException(status_code=409, detail="domain already in use") from exc
    await db.audit(
        "domain.custom_add",
        tenant_id=tenant_id,
        target=host,
        after={"host": host, "kind": "custom", "status": "pending", "slug": tenant["slug"]},
    )
    response.headers["Cache-Control"] = "no-store"
    return DomainWithVerification(
        domain=_domain_view(row),
        verification=_instructions(
            host, token, expires_at, _routing_target(settings, str(tenant["slug"]))
        ),
    )


@domains_router.post("/{domain_id}/verify", operation_id="verifyCustomDomain")
async def verify_custom_domain(
    tenant_id: UUID, domain_id: UUID, db: CurrentPlatformDB
) -> VerifyResult:
    """Check the `_fss-verify.<host>` TXT record against the stored token hash."""
    tenant = await tenant_row(db.session, tenant_id)
    row = await _domain_row(db, tenant_id, domain_id)
    if row.kind != "custom" or row.status != "pending":
        raise HTTPException(status_code=409, detail=f"domain is {row.status}")
    if not VERIFY_LIMITER.allow(f"{db.admin_id}:{domain_id}"):
        raise HTTPException(
            status_code=429,
            detail="too many verification checks; wait a minute",
            headers={"Retry-After": str(VERIFY_LIMITER.retry_after(f"{db.admin_id}:{domain_id}"))},
        )
    error: str | None = None
    if row.verification_expires_at is not None and row.verification_expires_at <= datetime.now(UTC):
        error = "token_expired"
    else:
        try:
            txt_values = await domain_dns.lookup_txt(f"_fss-verify.{row.host}")
        except domain_dns.DnsLookupError:
            error = "dns_unavailable"
            txt_values = []
        if error is None:
            matched = False
            for value in txt_values:
                presented = value.strip()
                if presented.startswith(TXT_PREFIX):
                    presented = presented[len(TXT_PREFIX) :]
                digest = hashlib.sha256(presented.encode()).hexdigest()
                if hmac.compare_digest(digest, row.verification_token_hash or ""):
                    matched = True
                    break
            if not matched:
                error = "txt_not_found" if not txt_values else "txt_mismatch"
    await db.scope(tenant_id)
    if error is None:
        updated = (
            await db.session.execute(
                text(
                    "UPDATE tenant_domains SET status = 'verified', verified_at = now(),"
                    " verification_token_hash = NULL, verification_expires_at = NULL,"
                    " last_checked_at = now(), verification_error = NULL"
                    " WHERE id = :id AND tenant_id = :t AND status = 'pending'"
                    " AND verification_token_hash = :hash"
                    " RETURNING id, tenant_id, host, kind, status, is_primary, verified_at,"
                    " activated_at, verification_expires_at, last_checked_at,"
                    " verification_error, created_at, updated_at"
                ),
                {"id": domain_id, "t": tenant_id, "hash": row.verification_token_hash},
            )
        ).first()
        if updated is None:  # token regenerated while DNS was being checked
            raise HTTPException(status_code=409, detail="verification token changed; retry")
        await db.audit(
            "domain.verify",
            tenant_id=tenant_id,
            target=row.host,
            before={"status": "pending"},
            after={"status": "verified", "slug": tenant["slug"]},
        )
        return VerifyResult(domain=_domain_view(updated), verified=True, error=None)
    updated = (
        await db.session.execute(
            text(
                "UPDATE tenant_domains SET last_checked_at = now(),"
                " verification_error = :err WHERE id = :id AND tenant_id = :t"
                " RETURNING id, tenant_id, host, kind, status, is_primary, verified_at,"
                " activated_at, verification_expires_at, last_checked_at,"
                " verification_error, created_at, updated_at"
            ),
            {"id": domain_id, "t": tenant_id, "err": error},
        )
    ).one()
    await db.audit(
        "domain.verify_failed",
        tenant_id=tenant_id,
        target=row.host,
        after={"status": "pending", "error": error, "slug": tenant["slug"]},
    )
    return VerifyResult(domain=_domain_view(updated), verified=False, error=error)


@domains_router.post("/{domain_id}/regenerate-token", operation_id="regenerateDomainToken")
async def regenerate_domain_token(
    tenant_id: UUID, domain_id: UUID, db: CurrentPlatformDB, response: Response
) -> DomainWithVerification:
    """New verification token (shown once); the old one stops working at once."""
    tenant = await tenant_row(db.session, tenant_id)
    settings = await load_settings(db.session)
    row = await _domain_row(db, tenant_id, domain_id)
    if row.kind != "custom":
        raise HTTPException(status_code=409, detail="platform subdomains need no token")
    if row.status == "active":
        raise HTTPException(status_code=409, detail="deactivate the domain before re-verifying it")
    token, digest, expires_at = new_verification_token()
    await db.scope(tenant_id)
    updated = (
        await db.session.execute(
            text(
                "UPDATE tenant_domains SET status = 'pending', is_primary = false,"
                " verified_at = NULL, activated_at = NULL,"
                " verification_token_hash = :hash, verification_expires_at = :exp,"
                " verification_error = NULL WHERE id = :id AND tenant_id = :t"
                " RETURNING id, tenant_id, host, kind, status, is_primary, verified_at,"
                " activated_at, verification_expires_at, last_checked_at,"
                " verification_error, created_at, updated_at"
            ),
            {"id": domain_id, "t": tenant_id, "hash": digest, "exp": expires_at},
        )
    ).one()
    await _promote_primary(db, tenant_id)
    await db.audit(
        "domain.token_regenerate",
        tenant_id=tenant_id,
        target=row.host,
        before={"status": row.status},
        after={"status": "pending", "slug": tenant["slug"]},
    )
    response.headers["Cache-Control"] = "no-store"
    return DomainWithVerification(
        domain=_domain_view(updated),
        verification=_instructions(
            row.host, token, expires_at, _routing_target(settings, str(tenant["slug"]))
        ),
    )


@domains_router.post("/{domain_id}/activate", operation_id="activateSchoolDomain")
async def activate_school_domain(
    tenant_id: UUID,
    domain_id: UUID,
    db: CurrentPlatformDB,
    body: ReasonBody | None = None,
) -> SchoolDomain:
    tenant = await tenant_row(db.session, tenant_id)
    row = await _domain_row(db, tenant_id, domain_id)
    allowed = (
        row.status == "verified"
        or (row.status == "disabled" and row.kind == "platform_subdomain")
        or (row.status == "disabled" and row.kind == "custom" and row.verified_at is not None)
    )
    if not allowed:
        raise HTTPException(
            status_code=409,
            detail=f"a {row.status} domain cannot be activated"
            + ("; verify it first" if row.kind == "custom" else ""),
        )
    await db.scope(tenant_id)
    updated = (
        await db.session.execute(
            text(
                "UPDATE tenant_domains SET status = 'active', activated_at = now(),"
                " verification_error = NULL WHERE id = :id AND tenant_id = :t"
                " RETURNING id, tenant_id, host, kind, status, is_primary, verified_at,"
                " activated_at, verification_expires_at, last_checked_at,"
                " verification_error, created_at, updated_at"
            ),
            {"id": domain_id, "t": tenant_id},
        )
    ).one()
    await _promote_primary(db, tenant_id)
    await db.audit(
        "domain.activate",
        tenant_id=tenant_id,
        target=row.host,
        before={"status": row.status},
        after={"status": "active", "slug": tenant["slug"]},
        reason=body.reason if body else None,
    )
    return _domain_view(updated)


@domains_router.post("/{domain_id}/deactivate", operation_id="deactivateSchoolDomain")
async def deactivate_school_domain(
    tenant_id: UUID,
    domain_id: UUID,
    db: CurrentPlatformDB,
    body: ReasonBody | None = None,
) -> SchoolDomain:
    tenant = await tenant_row(db.session, tenant_id)
    row = await _domain_row(db, tenant_id, domain_id)
    if row.status not in ("active", "verified"):
        raise HTTPException(status_code=409, detail=f"domain is already {row.status}")
    await db.scope(tenant_id)
    updated = (
        await db.session.execute(
            text(
                "UPDATE tenant_domains SET status = 'disabled', is_primary = false"
                " WHERE id = :id AND tenant_id = :t"
                " RETURNING id, tenant_id, host, kind, status, is_primary, verified_at,"
                " activated_at, verification_expires_at, last_checked_at,"
                " verification_error, created_at, updated_at"
            ),
            {"id": domain_id, "t": tenant_id},
        )
    ).one()
    await _promote_primary(db, tenant_id)
    await db.audit(
        "domain.deactivate",
        tenant_id=tenant_id,
        target=row.host,
        before={"status": row.status},
        after={"status": "disabled", "slug": tenant["slug"]},
        reason=body.reason if body else None,
    )
    return _domain_view(updated)


@domains_router.post("/{domain_id}/primary", operation_id="setPrimarySchoolDomain")
async def set_primary_school_domain(
    tenant_id: UUID, domain_id: UUID, db: CurrentPlatformDB
) -> SchoolDomain:
    tenant = await tenant_row(db.session, tenant_id)
    row = await _domain_row(db, tenant_id, domain_id)
    if row.status != "active":
        raise HTTPException(status_code=409, detail="only an active domain can be primary")
    await db.scope(tenant_id)
    await db.session.execute(
        text(
            "UPDATE tenant_domains SET is_primary = (id = :id)"
            " WHERE tenant_id = :t AND status = 'active'"
        ),
        {"id": domain_id, "t": tenant_id},
    )
    await db.audit(
        "domain.primary",
        tenant_id=tenant_id,
        target=row.host,
        after={"host": row.host, "slug": tenant["slug"]},
    )
    return _domain_view(await _domain_row(db, tenant_id, domain_id))


@domains_router.delete("/{domain_id}", operation_id="removeSchoolDomain")
async def remove_school_domain(
    tenant_id: UUID, domain_id: UUID, db: CurrentPlatformDB
) -> DomainList:
    """Remove a custom domain. Platform subdomains are disabled, not removed,
    so the pattern fallback can never resurrect a removed subdomain."""
    tenant = await tenant_row(db.session, tenant_id)
    row = await _domain_row(db, tenant_id, domain_id)
    if row.kind != "custom":
        raise HTTPException(status_code=409, detail="platform subdomains are disabled, not removed")
    await db.scope(tenant_id)
    await db.session.execute(
        text("DELETE FROM tenant_domains WHERE id = :id AND tenant_id = :t"),
        {"id": domain_id, "t": tenant_id},
    )
    await _promote_primary(db, tenant_id)
    await db.audit(
        "domain.remove",
        tenant_id=tenant_id,
        target=row.host,
        before={"host": row.host, "kind": row.kind, "status": row.status},
        after={"slug": tenant["slug"]},
    )
    return await _domain_list(db, tenant_id)
