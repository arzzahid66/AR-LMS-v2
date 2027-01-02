"""School domains (0045): platform settings, auto subdomains, verified customs.

The security core: a custom hostname routes ONLY when verified + active,
hostnames are globally unique, the platform namespace cannot be claimed,
verification tokens exist only as hashes (shown once), and existing hosts /
?school= behaviour are untouched.
"""

import struct
from collections.abc import AsyncIterator
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncEngine

from app.platform import domain_dns, domains
from app.platform.domains import normalize_hostname, validate_pattern
from tests.conftest import TEST_USER_ID, School, set_context
from tests.test_platform import Admin, P, admin, platform, sign_in  # noqa: F401 (fixtures)

pytestmark = pytest.mark.anyio

SETTINGS = f"{P}/settings/domains"


@pytest.fixture
async def restore_settings() -> AsyncIterator[None]:
    """platform_settings is a singleton: leave it exactly as found.

    Restored as fss_platform: fss_owner has only the owner_resolve SELECT
    policy on the table, so an owner UPDATE would silently touch zero rows.
    """
    from app.core.db import create_engine
    from app.platform.config import get_platform_settings

    domains.VERIFY_LIMITER.clear()
    engine = create_engine(get_platform_settings().platform_database_url.get_secret_value())
    async with engine.connect() as conn:
        before = (
            await conn.execute(
                text(
                    "SELECT base_domain, subdomain_pattern, custom_domains_enabled,"
                    " hosting_provider, web_host, api_host, admin_host,"
                    " deployment_status, ssl_status, deployment_notes, ssl_notes"
                    " FROM platform_settings WHERE id = 1"
                )
            )
        ).one()
    yield
    async with engine.begin() as conn:
        await set_context(conn, None, TEST_USER_ID)
        await conn.execute(
            text(
                "UPDATE platform_settings SET base_domain = :base_domain,"
                " subdomain_pattern = :subdomain_pattern,"
                " custom_domains_enabled = :custom_domains_enabled,"
                " hosting_provider = :hosting_provider, web_host = :web_host,"
                " api_host = :api_host, admin_host = :admin_host,"
                " deployment_status = :deployment_status, ssl_status = :ssl_status,"
                " deployment_notes = :deployment_notes, ssl_notes = :ssl_notes"
                " WHERE id = 1"
            ),
            dict(before._asdict()),
        )
    await engine.dispose()


async def put_settings(
    client: httpx.AsyncClient, headers: dict[str, str], **over: Any
) -> httpx.Response:
    body: dict[str, Any] = {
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
        **over,
    }
    return await client.put(SETTINGS, headers=headers, json=body)


async def resolve(app_engine: AsyncEngine, host: str) -> list[tuple[UUID, str]]:
    async with app_engine.begin() as conn:
        rows = (await conn.execute(text("SELECT * FROM resolve_tenant(:h)"), {"h": host})).all()
    return [(r.tenant_id, r.status) for r in rows]


def uniq_host(prefix: str = "portal") -> str:
    return f"{prefix}.school-{uuid4().hex[:10]}.com"


async def add_custom(
    client: httpx.AsyncClient, headers: dict[str, str], school: School, host: str
) -> httpx.Response:
    return await client.post(
        f"{P}/schools/{school.id}/domains/custom", headers=headers, json={"host": host}
    )


# ---- pure validation ----


def test_hostname_normalisation_and_pattern() -> None:
    assert normalize_hostname(" Portal.FatimaSchool.COM. ") == "portal.fatimaschool.com"
    assert normalize_hostname("münchen.example.com") == "xn--mnchen-3ya.example.com"
    assert normalize_hostname("xn--mnchen-3ya.example.com") == "xn--mnchen-3ya.example.com"
    for bad in (
        "https://x.com",
        "x.com:443",
        "a_b.com",
        "127.0.0.1",
        "localhost",
        "x.localhost",
        "ar-lms-web.vercel.app",
        # Shared-hosting / public-suffix apexes (S2): the suffix check alone
        # used to let these through as a custom domain or a base domain.
        "vercel.app",
        "github.io",
        "netlify.app",
        "amazonaws.com",
        "azurewebsites.net",
        "co.uk",
        "edu.pk",
        "com.pk",
        "-bad.com",
        "bad-.com",
        "single",
        "x.123",
    ):
        with pytest.raises(ValueError):
            normalize_hostname(bad)
    # Registrable domains under a two-label suffix are fine; display-only
    # deployment hosts may sit on a shared suffix (allow_shared_suffix).
    assert normalize_hostname("school.edu.pk") == "school.edu.pk"
    assert normalize_hostname("vercel.app", allow_shared_suffix=True) == "vercel.app"
    assert normalize_hostname("amazonaws.com", allow_shared_suffix=True) == "amazonaws.com"
    assert validate_pattern("{slug}.{base}") == "{slug}.{base}"
    assert validate_pattern("portal.{slug}.{base}") == "portal.{slug}.{base}"
    for bad_pattern in ("{slug}", "{base}.{slug}", "{slug}.{slug}.{base}", "x.{base}"):
        with pytest.raises(ValueError):
            validate_pattern(bad_pattern)


def test_dns_txt_packet_parsing() -> None:
    name = domain_dns._encode_name("_fss-verify.portal.example.com")
    txt = b"fss-verify=abc123"
    rdata = bytes([len(txt)]) + txt
    packet = struct.pack(">HHHHHH", 42, 0x8180, 1, 1, 0, 0)
    packet += name + struct.pack(">HH", 16, 1)
    packet += b"\xc0\x0c" + struct.pack(">HHIH", 16, 1, 300, len(rdata)) + rdata
    values, cname, truncated = domain_dns._parse_answers(packet, 42)
    assert values == ["fss-verify=abc123"] and cname is None and not truncated
    with pytest.raises(domain_dns.DnsLookupError):
        domain_dns._parse_answers(packet, 43)  # wrong query id: ignored as hostile


# ---- settings + auto subdomains ----


async def test_settings_defaults_backfill_and_base_change(
    platform: httpx.AsyncClient,  # noqa: F811
    restore_settings: None,
    admin: Admin,  # noqa: F811
    two_schools: tuple[School, School],
    app_engine: AsyncEngine,
    owner_engine: AsyncEngine,
) -> None:
    a, b = two_schools
    headers = await sign_in(platform, admin)
    r = await platform.get(SETTINGS, headers=headers)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["base_domain"] is None
    assert body["base_domain_source"] == "env"
    assert body["effective_base_domain"] == "localhost"
    assert body["custom_domains_enabled"] is False

    for over in (
        {"subdomain_pattern": "{base}.{slug}"},
        {"base_domain": "admin.fslms.com"},
        {"base_domain": "fslms.com", "web_host": "fslms.com"},
        {"base_domain": "not a domain"},
        {"web_host": "https://x.example"},
    ):
        r = await put_settings(platform, headers, **over)
        assert r.status_code == 422, (over, r.text)

    r = await put_settings(
        platform,
        headers,
        base_domain="FSLMS.com",
        custom_domains_enabled=True,
        hosting_provider="Vercel",
        web_host="ar-lms-web.vercel.app",
        admin_host="ar-lms-admin.vercel.app",
        deployment_status="dns_pending",
        ssl_status="pending",
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["base_domain"] == "fslms.com"
    assert body["example_school_host"] == "fatimaschool.fslms.com"
    assert body["wildcard_host"] == "*.fslms.com"
    assert body["backfilled_domains"] >= 2

    # Existing schools got active platform subdomains; old hosts still route.
    assert await resolve(app_engine, f"{a.slug}.fslms.com") == [(a.id, "active")]
    assert await resolve(app_engine, a.host) == [(a.id, "active")]
    assert await resolve(app_engine, "www.fslms.com") == []
    assert await resolve(app_engine, "fslms.com") == []
    listed = (await platform.get(f"{P}/schools/{a.id}/domains", headers=headers)).json()
    assert listed["base_domain_configured"] is True
    assert listed["platform_subdomain_host"] == f"{a.slug}.fslms.com"
    kinds = {(d["host"], d["kind"], d["status"]) for d in listed["items"]}
    assert (f"{a.slug}.fslms.com", "platform_subdomain", "active") in kinds

    # Base change: new pattern host routes (backfilled), old host keeps working.
    r = await put_settings(platform, headers, base_domain="schools.example.org")
    assert r.status_code == 200, r.text
    assert await resolve(app_engine, f"{a.slug}.schools.example.org") == [(a.id, "active")]
    assert await resolve(app_engine, f"{a.slug}.fslms.com") == [(a.id, "active")]
    # Even without the backfilled row the pattern fallback routes by slug...
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await conn.execute(
            text("DELETE FROM tenant_domains WHERE host = :h"),
            {"h": f"{a.slug}.schools.example.org"},
        )
    assert await resolve(app_engine, f"{a.slug}.schools.example.org") == [(a.id, "active")]
    # ...but a disabled row blocks the fallback: disabling really disables.
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await conn.execute(
            text(
                "INSERT INTO tenant_domains (tenant_id, host, kind, status)"
                " VALUES (:t, :h, 'platform_subdomain', 'disabled')"
            ),
            {"t": a.id, "h": f"{a.slug}.schools.example.org"},
        )
    assert await resolve(app_engine, f"{a.slug}.schools.example.org") == []
    assert await resolve(app_engine, f"{b.slug}.schools.example.org") == [(b.id, "active")]


async def test_school_creation_auto_subdomain(
    platform: httpx.AsyncClient,  # noqa: F811
    restore_settings: None,
    admin: Admin,  # noqa: F811
    app_engine: AsyncEngine,
) -> None:
    headers = await sign_in(platform, admin)
    r = await put_settings(platform, headers, base_domain="fslms.com")
    assert r.status_code == 200, r.text
    slug = f"fatima-{uuid4().hex[:8]}"
    r = await platform.post(
        f"{P}/schools", headers=headers, json={"slug": slug, "name": "Fatima School"}
    )
    assert r.status_code == 201, r.text
    school = r.json()["school"]
    admin.created_tenants.append(UUID(school["id"]))
    assert school["primary_host"] == f"{slug}.fslms.com"
    assert await resolve(app_engine, f"{slug}.fslms.com") == [(UUID(school["id"]), "trial")]
    listed = (await platform.get(f"{P}/schools/{school['id']}/domains", headers=headers)).json()
    # Primary slug subdomain plus the school-code alias (fssNN.<base>, 0075).
    assert {(d["host"], d["kind"], d["status"], d["is_primary"]) for d in listed["items"]} == {
        (f"{slug}.fslms.com", "platform_subdomain", "active", True),
        (f"{school['school_code'].lower()}.fslms.com", "platform_subdomain", "active", False),
    }
    # A pattern with a fixed label (portal.{slug}.{base}) also auto-creates.
    r = await put_settings(
        platform, headers, base_domain="fslms.com", subdomain_pattern="portal.{slug}.{base}"
    )
    assert r.status_code == 200, r.text
    slug2 = f"city-{uuid4().hex[:8]}"
    r = await platform.post(
        f"{P}/schools", headers=headers, json={"slug": slug2, "name": "City School"}
    )
    assert r.status_code == 201, r.text
    admin.created_tenants.append(UUID(r.json()["school"]["id"]))
    assert r.json()["school"]["primary_host"] == f"portal.{slug2}.fslms.com"
    # Exact domains: the code alias is the pattern host of the code
    # (portal.fssNN.fslms.com), never fssNN.<slug>.fslms.com (0075).
    code2 = r.json()["school"]["school_code"].lower()
    listed = (
        await platform.get(f"{P}/schools/{r.json()['school']['id']}/domains", headers=headers)
    ).json()
    assert {(d["host"], d["kind"], d["status"], d["is_primary"]) for d in listed["items"]} == {
        (f"portal.{slug2}.fslms.com", "platform_subdomain", "active", True),
        (f"portal.{code2}.fslms.com", "platform_subdomain", "active", False),
    }
    assert await resolve(app_engine, f"portal.{code2}.fslms.com") == [
        (UUID(r.json()["school"]["id"]), "trial")
    ]
    # A reserved slug still cannot be created under the base domain.
    r = await platform.post(f"{P}/schools", headers=headers, json={"slug": "portal", "name": "X"})
    assert r.status_code == 422


async def test_settings_conflict_with_existing_domain(
    platform: httpx.AsyncClient,  # noqa: F811
    restore_settings: None,
    admin: Admin,  # noqa: F811
    two_schools: tuple[School, School],
) -> None:
    a, b = two_schools
    headers = await sign_in(platform, admin)
    r = await put_settings(platform, headers, custom_domains_enabled=True)
    assert r.status_code == 200, r.text
    # School A claims the hostname that would be B's subdomain under example.com.
    host = f"{b.slug}.example.com"
    r = await add_custom(platform, headers, a, host)
    assert r.status_code == 201, r.text
    domain_id = r.json()["domain"]["id"]
    r = await put_settings(platform, headers, base_domain="example.com")
    assert r.status_code == 409, r.text
    # The base domain itself cannot be a school domain either.
    r = await put_settings(platform, headers, base_domain=host)
    assert r.status_code == 409, r.text
    r = await platform.delete(f"{P}/schools/{a.id}/domains/{domain_id}", headers=headers)
    assert r.status_code == 200, r.text


# ---- custom domain lifecycle ----


async def test_custom_domain_lifecycle(
    platform: httpx.AsyncClient,  # noqa: F811
    restore_settings: None,
    admin: Admin,  # noqa: F811
    two_schools: tuple[School, School],
    app_engine: AsyncEngine,
    owner_engine: AsyncEngine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    a, _b = two_schools
    headers = await sign_in(platform, admin)
    # Switched off by default.
    r = await add_custom(platform, headers, a, uniq_host())
    assert r.status_code == 403, r.text
    r = await put_settings(
        platform,
        headers,
        base_domain="fslms.com",
        custom_domains_enabled=True,
        web_host="ar-lms-web.vercel.app",
    )
    assert r.status_code == 200, r.text

    host = uniq_host()
    r = await add_custom(platform, headers, a, host.upper())
    assert r.status_code == 201, r.text
    assert r.headers.get("cache-control") == "no-store"
    created = r.json()
    domain = created["domain"]
    assert domain["host"] == host and domain["status"] == "pending"
    verification = created["verification"]
    token = verification["token"]
    assert verification["txt_name"] == f"_fss-verify.{host}"
    assert verification["txt_value"] == f"fss-verify={token}"
    records = {rec["type"]: rec for rec in verification["records"]}
    assert records["CNAME"]["value"] == "ar-lms-web.vercel.app"

    # Pending never routes and cannot be activated or made primary.
    assert await resolve(app_engine, host) == []
    base = f"{P}/schools/{a.id}/domains/{domain['id']}"
    assert (await platform.post(f"{base}/activate", headers=headers)).status_code == 409
    assert (await platform.post(f"{base}/primary", headers=headers)).status_code == 409

    async def wrong_txt(name: str) -> list[str]:
        assert name == f"_fss-verify.{host}"
        return ["fss-verify=not-the-token"]

    monkeypatch.setattr(domain_dns, "lookup_txt", wrong_txt)
    r = await platform.post(f"{base}/verify", headers=headers)
    assert r.status_code == 200 and r.json()["verified"] is False
    assert r.json()["error"] == "txt_mismatch"
    assert await resolve(app_engine, host) == []

    async def right_txt(name: str) -> list[str]:
        return [f"fss-verify={token}"]

    monkeypatch.setattr(domain_dns, "lookup_txt", right_txt)
    r = await platform.post(f"{base}/verify", headers=headers)
    assert r.json()["verified"] is True and r.json()["domain"]["status"] == "verified"
    assert await resolve(app_engine, host) == []  # verified is not active yet

    r = await platform.post(f"{base}/activate", headers=headers, json={})
    assert r.json()["status"] == "active"
    assert await resolve(app_engine, host) == [(a.id, "active")]
    r = await platform.post(f"{base}/primary", headers=headers)
    assert r.json()["is_primary"] is True
    detail = (await platform.get(f"{P}/schools/{a.id}", headers=headers)).json()
    assert detail["primary_host"] == host

    # Regenerating a live domain is refused; deactivate first.
    assert (await platform.post(f"{base}/regenerate-token", headers=headers)).status_code == 409
    r = await platform.post(f"{base}/deactivate", headers=headers, json={"reason": "test"})
    assert r.json()["status"] == "disabled" and r.json()["is_primary"] is False
    assert await resolve(app_engine, host) == []
    listed = (await platform.get(f"{P}/schools/{a.id}/domains", headers=headers)).json()
    primaries = [d for d in listed["items"] if d["is_primary"]]
    assert len(primaries) == 1 and primaries[0]["status"] == "active"

    # Regenerate: old token dies, new token verifies, then remove.
    r = await platform.post(f"{base}/regenerate-token", headers=headers)
    assert r.status_code == 200, r.text
    new_token = r.json()["verification"]["token"]
    assert new_token != token and r.json()["domain"]["status"] == "pending"
    monkeypatch.setattr(domain_dns, "lookup_txt", right_txt)  # old token
    r = await platform.post(f"{base}/verify", headers=headers)
    assert r.json()["verified"] is False

    async def new_txt(name: str) -> list[str]:
        return [f"fss-verify={new_token}"]

    monkeypatch.setattr(domain_dns, "lookup_txt", new_txt)
    r = await platform.post(f"{base}/verify", headers=headers)
    assert r.json()["verified"] is True
    r = await platform.delete(base, headers=headers)
    assert r.status_code == 200
    assert host not in {d["host"] for d in r.json()["items"]}
    assert await resolve(app_engine, host) == []

    # Audit: every step recorded, neither token nor its hash anywhere.
    async with owner_engine.connect() as conn:
        actions = [
            r[0]
            for r in await conn.execute(
                text(
                    "SELECT action FROM platform_audit_log WHERE actor_id = :a"
                    " AND action LIKE 'domain.%' ORDER BY at, id"
                ),
                {"a": admin.id},
            )
        ]
        dump = (
            await conn.execute(
                text(
                    "SELECT coalesce(string_agg(coalesce(before::text,'') ||"
                    " coalesce(after::text,''), ' '), '') FROM platform_audit_log"
                    " WHERE actor_id = :a"
                ),
                {"a": admin.id},
            )
        ).scalar_one()
    for expected in (
        "domain.settings",
        "domain.custom_add",
        "domain.verify_failed",
        "domain.verify",
        "domain.activate",
        "domain.primary",
        "domain.deactivate",
        "domain.token_regenerate",
        "domain.remove",
    ):
        assert expected in actions, actions
    assert token not in dump and new_token not in dump
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id)
        audit_dump = (
            await conn.execute(
                text(
                    "SELECT coalesce(string_agg(coalesce(before::text,'') ||"
                    " coalesce(after::text,''), ' '), '') FROM audit_log"
                    " WHERE table_name = 'tenant_domains'"
                )
            )
        ).scalar_one()
    assert "verification_token_hash" not in audit_dump


async def test_custom_domain_reserved_duplicate_and_cross_tenant(
    platform: httpx.AsyncClient,  # noqa: F811
    restore_settings: None,
    admin: Admin,  # noqa: F811
    two_schools: tuple[School, School],
) -> None:
    a, b = two_schools
    headers = await sign_in(platform, admin)
    r = await put_settings(
        platform,
        headers,
        base_domain="fslms.com",
        custom_domains_enabled=True,
        web_host="ar-lms-web.vercel.app",
        admin_host="ar-lms-admin.vercel.app",
    )
    assert r.status_code == 200, r.text
    for host in (
        "fslms.com",
        "www.fslms.com",
        "admin.fslms.com",
        f"{a.slug}.fslms.com",  # another (own) school's subdomain
        f"{b.slug}.fslms.com",
        "ar-lms-web.vercel.app",
        "ar-lms-admin.vercel.app",
        "https://portal.example.com",
        "127.0.0.1",
    ):
        r = await add_custom(platform, headers, b, host)
        assert r.status_code == 422, (host, r.text)
    host = uniq_host()
    r = await add_custom(platform, headers, a, host)
    assert r.status_code == 201, r.text
    domain_id = r.json()["domain"]["id"]
    # Duplicate across schools is impossible, even while only pending.
    r = await add_custom(platform, headers, b, host)
    assert r.status_code == 409, r.text
    # Another school's domain id is not found under this school.
    for method, suffix in (
        ("POST", "verify"),
        ("POST", "activate"),
        ("POST", "deactivate"),
        ("POST", "primary"),
        ("POST", "regenerate-token"),
    ):
        r = await platform.request(
            method, f"{P}/schools/{b.id}/domains/{domain_id}/{suffix}", headers=headers
        )
        assert r.status_code == 404, (suffix, r.text)
    r = await platform.delete(f"{P}/schools/{b.id}/domains/{domain_id}", headers=headers)
    assert r.status_code == 404
    # Platform subdomains cannot be removed (disable instead).
    listed = (await platform.get(f"{P}/schools/{a.id}/domains", headers=headers)).json()
    platform_domain = next(d for d in listed["items"] if d["kind"] == "platform_subdomain")
    r = await platform.delete(
        f"{P}/schools/{a.id}/domains/{platform_domain['id']}", headers=headers
    )
    assert r.status_code == 409
    # Unauthenticated / school tokens cannot reach any of this.
    assert (await platform.get(SETTINGS)).status_code == 401
    assert (await platform.get(SETTINGS, headers=a.headers())).status_code == 401


async def test_apex_instructions_and_token_expiry(
    platform: httpx.AsyncClient,  # noqa: F811
    restore_settings: None,
    admin: Admin,  # noqa: F811
    two_schools: tuple[School, School],
    owner_engine: AsyncEngine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    a, _b = two_schools
    headers = await sign_in(platform, admin)
    r = await put_settings(
        platform, headers, custom_domains_enabled=True, web_host="ar-lms-web.vercel.app"
    )
    assert r.status_code == 200, r.text
    for host in (f"school-{uuid4().hex[:10]}.com", f"school-{uuid4().hex[:8]}.edu.pk"):
        r = await add_custom(platform, headers, a, host)
        assert r.status_code == 201, r.text
        types = [rec["type"] for rec in r.json()["verification"]["records"]]
        assert types == ["TXT", "ALIAS/ANAME"], host
    host = uniq_host()
    r = await add_custom(platform, headers, a, host)
    domain_id = r.json()["domain"]["id"]
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await conn.execute(
            text(
                "UPDATE tenant_domains SET verification_expires_at = now() - interval '1 day'"
                " WHERE id = :id"
            ),
            {"id": domain_id},
        )

    async def any_txt(name: str) -> list[str]:
        return ["fss-verify=whatever"]

    monkeypatch.setattr(domain_dns, "lookup_txt", any_txt)
    r = await platform.post(f"{P}/schools/{a.id}/domains/{domain_id}/verify", headers=headers)
    assert r.json()["verified"] is False and r.json()["error"] == "token_expired"


async def test_app_role_cannot_touch_domain_tables(
    app_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _b = two_schools
    for sql in (
        "SELECT * FROM platform_settings",
        "UPDATE platform_settings SET base_domain = 'evil.example'",
        "SELECT * FROM tenant_domains",
        "UPDATE tenant_domains SET status = 'active'",
        "DELETE FROM tenant_domains",
    ):
        with pytest.raises(DBAPIError, match="permission denied"):
            async with app_engine.begin() as conn:
                await set_context(conn, a.id, TEST_USER_ID)
                await conn.execute(text(sql))


async def test_suspended_school_custom_host_still_refused(
    client: httpx.AsyncClient,
    suspended_school: School,
    app_engine: AsyncEngine,
    owner_engine: AsyncEngine,
) -> None:
    host = uniq_host()
    async with owner_engine.begin() as conn:
        await set_context(conn, suspended_school.id, TEST_USER_ID)
        await conn.execute(
            text(
                "INSERT INTO tenant_domains (tenant_id, host, kind, status, verified_at,"
                " activated_at) VALUES (:t, :h, 'custom', 'active', now(), now())"
            ),
            {"t": suspended_school.id, "h": host},
        )
    assert await resolve(app_engine, host) == [(suspended_school.id, "suspended")]
    r = await client.get("/api/v1/branches", headers={"Host": host})
    assert r.status_code == 403


# ---- security S1-S4 ----


def test_dns_lookup_total_deadline(monkeypatch: pytest.MonkeyPatch) -> None:
    """S4: wrong-source junk and a dripping TCP reply share one deadline."""
    clock = {"now": 1000.0}
    monkeypatch.setattr("app.platform.domain_dns.time.monotonic", lambda: clock["now"])
    monkeypatch.setattr(domain_dns, "_system_resolver", lambda: "192.0.2.53")

    class JunkUdp:
        def __enter__(self) -> "JunkUdp":
            return self

        def __exit__(self, *args: object) -> None:
            return None

        def settimeout(self, _timeout: float) -> None:
            return None

        def sendto(self, _packet: bytes, _addr: tuple[str, int]) -> None:
            return None

        def recvfrom(self, _size: int) -> tuple[bytes, tuple[str, int]]:
            clock["now"] += 1.0  # each junk packet burns a second of budget
            return b"junk", ("198.51.100.9", 53)  # never the resolver asked

    monkeypatch.setattr("app.platform.domain_dns.socket.socket", lambda *a: JunkUdp())
    with pytest.raises(domain_dns.DnsLookupError):
        domain_dns._lookup_txt_sync("_fss-verify.portal.example.com", deadline=1003.0)
    assert clock["now"] <= 1004.0  # stopped at the deadline, not per-packet

    # TCP drip: one byte per second against a 3-second total budget.
    clock["now"] = 2000.0

    class DripTcp:
        def settimeout(self, _timeout: float) -> None:
            return None

        def recv(self, _size: int) -> bytes:
            clock["now"] += 1.0
            return b"\x00"

    with pytest.raises(domain_dns.DnsLookupError):
        domain_dns._recv_exactly(DripTcp(), 64, deadline=2003.0)  # type: ignore[arg-type]
    assert clock["now"] <= 2004.0


async def test_env_base_namespace_cannot_be_claimed(
    platform: httpx.AsyncClient,  # noqa: F811
    restore_settings: None,
    admin: Admin,  # noqa: F811
    two_schools: tuple[School, School],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """S1: settings base != env base must not free the env namespace."""
    a, b = two_schools
    headers = await sign_in(platform, admin)
    monkeypatch.setattr(domains, "env_base_domain", lambda: "envbase.example.com")
    r = await put_settings(platform, headers, base_domain="fslms.com", custom_domains_enabled=True)
    assert r.status_code == 200, r.text
    for host in (
        f"{b.slug}.envbase.example.com",  # the host ?school= forwarding derives
        "envbase.example.com",
        "anything.envbase.example.com",
        # S2 apexes / public suffixes as custom domains.
        "vercel.app",
        "github.io",
        "amazonaws.com",
        "co.uk",
        "edu.pk",
    ):
        r = await add_custom(platform, headers, a, host)
        assert r.status_code == 422, (host, r.text)
    # School creation is gated by the same validator.
    slug = f"claim-{uuid4().hex[:8]}"
    r = await platform.post(
        f"{P}/schools",
        headers=headers,
        json={"slug": slug, "name": "Claim", "host": f"{b.slug}.envbase.example.com"},
    )
    assert r.status_code == 422, r.text


async def test_school_creation_custom_host_pending_txt(
    platform: httpx.AsyncClient,  # noqa: F811
    restore_settings: None,
    admin: Admin,  # noqa: F811
    app_engine: AsyncEngine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """S1: creation-asserted custom = switch-gated, validated, pending TXT."""
    headers = await sign_in(platform, admin)
    r = await put_settings(
        platform,
        headers,
        base_domain="fslms.com",
        web_host="ar-lms-web.vercel.app",
        admin_host="console.example.org",
    )
    assert r.status_code == 200, r.text
    # Not portal.*: creation keeps the reserved-first-label rule (L3).
    custom_host = f"asserted-{uuid4().hex[:10]}.com"
    slug = f"asserted-{uuid4().hex[:8]}"
    # Switch off: refused, and no half-created school is left behind.
    r = await platform.post(
        f"{P}/schools",
        headers=headers,
        json={"slug": slug, "name": "Asserted", "host": custom_host},
    )
    assert r.status_code == 403, r.text
    listed = await platform.get(f"{P}/schools", headers=headers, params={"q": slug})
    assert listed.json()["total"] == 0
    # Invalid / reserved / namespace / deployment hosts: all 422.
    r = await put_settings(
        platform,
        headers,
        base_domain="fslms.com",
        custom_domains_enabled=True,
        web_host="ar-lms-web.vercel.app",
        admin_host="console.example.org",
    )
    assert r.status_code == 200, r.text
    for host in (
        "x.vercel.app",
        "vercel.app",
        "edu.pk",
        "127.0.0.1",
        "single",
        "other-school.fslms.com",
        "fslms.com",
        "console.example.org",  # deployment (admin) host
        "api.example.pk",  # reserved first label at creation (L3)
    ):
        bad_slug = f"bad-{uuid4().hex[:8]}"
        r = await platform.post(
            f"{P}/schools",
            headers=headers,
            json={"slug": bad_slug, "name": "Bad", "host": host},
        )
        assert r.status_code == 422, (host, r.text)
    # Switch on + valid custom: school live on its platform subdomain, the
    # custom host pending with no fake verification stamp and no routing.
    r = await platform.post(
        f"{P}/schools",
        headers=headers,
        json={"slug": slug, "name": "Asserted", "host": custom_host},
    )
    assert r.status_code == 201, r.text
    school = r.json()["school"]
    admin.created_tenants.append(UUID(school["id"]))
    assert school["primary_host"] == f"{slug}.fslms.com"
    assert await resolve(app_engine, custom_host) == []
    listed_domains = (
        await platform.get(f"{P}/schools/{school['id']}/domains", headers=headers)
    ).json()["items"]
    by_host = {d["host"]: d for d in listed_domains}
    assert by_host[f"{slug}.fslms.com"]["status"] == "active"
    assert by_host[f"{slug}.fslms.com"]["is_primary"] is True
    pending = by_host[custom_host]
    assert pending["kind"] == "custom" and pending["status"] == "pending"
    assert pending["verified_at"] is None and pending["is_primary"] is False
    base = f"{P}/schools/{school['id']}/domains/{pending['id']}"
    assert (await platform.post(f"{base}/activate", headers=headers)).status_code == 409
    # The pending flow completes honestly: regenerate -> TXT -> verify -> live.
    r = await platform.post(f"{base}/regenerate-token", headers=headers)
    assert r.status_code == 200, r.text
    token = r.json()["verification"]["token"]

    async def right_txt(name: str) -> list[str]:
        return [f"fss-verify={token}"]

    monkeypatch.setattr(domain_dns, "lookup_txt", right_txt)
    r = await platform.post(f"{base}/verify", headers=headers)
    assert r.json()["verified"] is True
    r = await platform.post(f"{base}/activate", headers=headers, json={})
    assert r.json()["status"] == "active"
    assert await resolve(app_engine, custom_host) == [(UUID(school["id"]), "trial")]


async def test_settings_apex_base_and_pattern_host_collisions(
    platform: httpx.AsyncClient,  # noqa: F811
    restore_settings: None,
    admin: Admin,  # noqa: F811
    two_schools: tuple[School, School],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """S2: apex/public-suffix base refused; pattern host vs deployment 409."""
    a, _b = two_schools
    headers = await sign_in(platform, admin)
    for base in ("vercel.app", "github.io", "amazonaws.com", "co.uk", "edu.pk", "com.pk"):
        r = await put_settings(platform, headers, base_domain=base)
        assert r.status_code == 422, (base, r.text)
    # Display-only deployment hosts may sit on a shared suffix.
    r = await put_settings(platform, headers, base_domain="fslms.com", web_host="vercel.app")
    assert r.status_code == 200, r.text
    # A school's pattern host must never be the web/api/admin/platform host.
    pattern = f"{a.slug}.collision.example.org"
    for field in ("web_host", "api_host", "admin_host"):
        r = await put_settings(
            platform, headers, base_domain="collision.example.org", **{field: pattern}
        )
        assert r.status_code == 409, (field, r.text)
    monkeypatch.setattr(domains, "env_platform_host", lambda: pattern)
    r = await put_settings(platform, headers, base_domain="collision.example.org")
    assert r.status_code == 409, r.text
    monkeypatch.undo()
    # Nor may a deployment host be an existing school domain.
    r = await put_settings(platform, headers, web_host=a.host)
    assert r.status_code == 409, r.text


async def test_base_change_keeps_disabled_school_disabled(
    platform: httpx.AsyncClient,  # noqa: F811
    restore_settings: None,
    admin: Admin,  # noqa: F811
    two_schools: tuple[School, School],
    app_engine: AsyncEngine,
) -> None:
    """S3: backfill must not resurrect a school with no active domain."""
    a, b = two_schools
    headers = await sign_in(platform, admin)
    r = await put_settings(platform, headers, base_domain="fslms.com")
    assert r.status_code == 200, r.text
    # Take school A fully offline: deactivate every active domain it has.
    items = (await platform.get(f"{P}/schools/{a.id}/domains", headers=headers)).json()["items"]
    for item in items:
        if item["status"] == "active":
            r = await platform.post(
                f"{P}/schools/{a.id}/domains/{item['id']}/deactivate",
                headers=headers,
                json={"reason": "offline for S3 test"},
            )
            assert r.status_code == 200, r.text
    new_base = f"moved-{uuid4().hex[:8]}.example.org"
    r = await put_settings(platform, headers, base_domain=new_base)
    assert r.status_code == 200, r.text
    # A stays offline on the new base (disabled row blocks the fallback);
    # B, which was online, migrates active as before.
    assert await resolve(app_engine, f"{a.slug}.{new_base}") == []
    assert await resolve(app_engine, f"{b.slug}.{new_base}") == [(b.id, "active")]
    items = (await platform.get(f"{P}/schools/{a.id}/domains", headers=headers)).json()["items"]
    moved = next(d for d in items if d["host"] == f"{a.slug}.{new_base}")
    assert moved["status"] == "disabled" and moved["is_primary"] is False
    assert moved["activated_at"] is None
