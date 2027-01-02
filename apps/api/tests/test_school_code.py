"""School code FSS01/FSS02/... (migration 0075): every school gets the next
code automatically, typing it in any case (?school=FSS01 forwards host
fss01.<base>) reaches that school, and the old ?school=<slug> link keeps
working. The 0075 backfill itself (test-school = FSS01, the rest in
creation order, alias hosts from the existing platform suffix) is verified
against a seeded pre-0075 database at migration time; a test here cannot
downgrade the shared test database."""

import re
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncEngine

from app.platform import domains
from tests.conftest import TEST_USER_ID, School, set_context
from tests.test_platform import (  # noqa: F401 (fixtures)
    Admin,
    P,
    admin,
    create_school,
    platform,
    school_api,
    sign_in,
)
from tests.test_school_domains import (  # noqa: F401
    add_custom,
    put_settings,
    resolve,
    restore_settings,
)

pytestmark = pytest.mark.anyio

CODE_RE = re.compile(r"^FSS[0-9]{2,}$")


def number(code: str) -> int:
    assert CODE_RE.match(code), code
    return int(code[3:])


async def test_codes_are_unique_formatted_and_increasing(
    owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, b = two_schools
    assert number(b.school_code) > number(a.school_code)
    # The DB refuses a duplicate code and a malformed one, whoever inserts.
    for bad_code in (a.school_code, a.school_code.lower(), "FSS1", "ABC01"):
        tid = uuid4()
        with pytest.raises(DBAPIError):
            async with owner_engine.begin() as conn:
                await set_context(conn, tid, TEST_USER_ID)
                await conn.execute(
                    text(
                        "INSERT INTO tenants (id, slug, name, school_code)"
                        " VALUES (:id, :slug, 'Copy', :code)"
                    ),
                    {"id": tid, "slug": f"copy-{tid.hex[:10]}", "code": bad_code},
                )


async def test_code_past_99_does_not_collide(owner_engine: AsyncEngine) -> None:
    """FSS99 is followed by FSS100, never a truncated FSS10 (lpad trap)."""
    codes: list[str] = []
    tids = [uuid4(), uuid4()]
    try:
        async with owner_engine.begin() as conn:
            # Jump to the boundary if the shared sequence has not crossed it.
            await conn.execute(
                text(
                    "SELECT setval('school_code_seq',"
                    " greatest((SELECT last_value FROM school_code_seq), 99))"
                )
            )
        for tid in tids:
            async with owner_engine.begin() as conn:
                await set_context(conn, tid, TEST_USER_ID)
                codes.append(
                    (
                        await conn.execute(
                            text(
                                "INSERT INTO tenants (id, slug, name)"
                                " VALUES (:id, :slug, 'Boundary') RETURNING school_code"
                            ),
                            {"id": tid, "slug": f"boundary-{tid.hex[:10]}"},
                        )
                    ).scalar_one()
                )
        assert number(codes[1]) == number(codes[0]) + 1
        assert number(codes[1]) >= 100
    finally:
        for tid in tids:
            async with owner_engine.begin() as conn:
                await set_context(conn, tid, TEST_USER_ID)
                await conn.execute(text("DELETE FROM tenants WHERE id = :id"), {"id": tid})
                await conn.execute(text("DELETE FROM audit_log"))


async def test_resolve_by_code_and_old_slug(
    platform: httpx.AsyncClient,  # noqa: F811
    restore_settings: None,  # noqa: F811
    admin: Admin,  # noqa: F811
    owner_engine: AsyncEngine,
    app_engine: AsyncEngine,
    two_schools: tuple[School, School],
) -> None:
    a, b = two_schools
    headers = await sign_in(platform, admin)
    r = await put_settings(platform, headers, base_domain="fslms.com")
    assert r.status_code == 200, r.text
    code_host = f"{a.school_code.lower()}.fslms.com"
    # Pattern fallback: no exact fssNN row exists for a fixture school, the
    # label matches lower(school_code). Any case works (host is lowered).
    assert await resolve(app_engine, code_host) == [(a.id, "active")]
    assert await resolve(app_engine, code_host.upper()) == [(a.id, "active")]
    assert await resolve(app_engine, f"{b.school_code.lower()}.fslms.com") == [(b.id, "active")]
    # The old slug link keeps working on the same base.
    assert await resolve(app_engine, f"{a.slug}.fslms.com") == [(a.id, "active")]
    assert await resolve(app_engine, a.host) == [(a.id, "active")]
    # An unknown code resolves to nobody.
    assert await resolve(app_engine, "fss99999999.fslms.com") == []
    # A disabled exact row blocks the code fallback, like a disabled slug host.
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await conn.execute(
            text(
                "INSERT INTO tenant_domains (tenant_id, host, kind, status)"
                " VALUES (:t, :h, 'platform_subdomain', 'disabled')"
            ),
            {"t": a.id, "h": code_host},
        )
    assert await resolve(app_engine, code_host) == []
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await conn.execute(text("DELETE FROM tenant_domains WHERE host = :h"), {"h": code_host})
    assert await resolve(app_engine, code_host) == [(a.id, "active")]


async def test_new_school_gets_next_code_alias_and_search(
    platform: httpx.AsyncClient,  # noqa: F811
    school_api: httpx.AsyncClient,  # noqa: F811
    admin: Admin,  # noqa: F811
    app_engine: AsyncEngine,
) -> None:
    headers = await sign_in(platform, admin)
    first = (await create_school(platform, admin, headers))["school"]
    second = (await create_school(platform, admin, headers))["school"]
    assert number(second["school_code"]) > number(first["school_code"])

    code_host = f"{first['school_code'].lower()}.localhost"
    # Alias host inserted at creation (same suffix as the primary host), so
    # the code resolves even with no settings base domain configured.
    assert code_host in first["domains"]
    assert first["primary_host"] == f"{first['slug']}.localhost"
    assert await resolve(app_engine, code_host) == [(UUID(first["id"]), "trial")]
    assert await resolve(app_engine, code_host.upper()) == [(UUID(first["id"]), "trial")]
    assert await resolve(app_engine, first["primary_host"]) == [(UUID(first["id"]), "trial")]

    # Super Admin list search finds the school by its code, any case.
    listed = (
        await platform.get(
            f"{P}/schools", headers=headers, params={"q": first["school_code"].lower()}
        )
    ).json()
    assert [s["id"] for s in listed["items"]] == [first["id"]]
    assert listed["items"][0]["school_code"] == first["school_code"]
    detail = (await platform.get(f"{P}/schools/{first['id']}", headers=headers)).json()
    assert detail["school_code"] == first["school_code"]

    # Public tenant (pre-login shell) carries the code of the resolved school.
    shell = await school_api.get("/api/v1/tenant", headers={"Host": code_host})
    assert shell.status_code == 200, shell.text
    assert shell.json()["school_code"] == first["school_code"]


async def test_code_shaped_slug_is_refused(
    platform: httpx.AsyncClient,  # noqa: F811
    admin: Admin,  # noqa: F811
) -> None:
    headers = await sign_in(platform, admin)
    for slug in ("fss01", "fss123"):
        r = await platform.post(
            f"{P}/schools", headers=headers, json={"slug": slug, "name": "Shadow"}
        )
        assert r.status_code == 422, r.text
    # Deterministic even when the derived host is taken: a created school's
    # code alias host (fssNN.localhost) already exists, so slug=<its code>
    # must still be the reserved 422, never masked as host-taken 409.
    created = (await create_school(platform, admin, headers))["school"]
    code_slug = created["school_code"].lower()
    assert f"{code_slug}.localhost" in created["domains"]
    r = await platform.post(
        f"{P}/schools",
        headers=headers,
        json={"slug": code_slug, "name": "Shadow", "host": f"{code_slug}.localhost"},
    )
    assert r.status_code == 422, r.text
    assert "reserved" in r.json()["detail"]


async def test_settings_code_host_collisions_are_409(
    platform: httpx.AsyncClient,  # noqa: F811
    restore_settings: None,  # noqa: F811
    admin: Admin,  # noqa: F811
    app_engine: AsyncEngine,
    two_schools: tuple[School, School],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Setting a base domain must not shadow a code link: the code pattern
    host gets the slug host's owner + deployment-host checks (409)."""
    a, b = two_schools
    headers = await sign_in(platform, admin)
    code_host = f"{b.school_code.lower()}.example.com"
    # Owner: school A holds B's would-be code host as a custom domain.
    r = await put_settings(platform, headers, custom_domains_enabled=True)
    assert r.status_code == 200, r.text
    r = await add_custom(platform, headers, a, code_host)
    assert r.status_code == 201, r.text
    domain_id = r.json()["domain"]["id"]
    r = await put_settings(platform, headers, base_domain="example.com")
    assert r.status_code == 409, r.text
    assert code_host in r.json()["detail"]
    r = await platform.delete(f"{P}/schools/{a.id}/domains/{domain_id}", headers=headers)
    assert r.status_code == 200, r.text
    # Deployment/platform hosts: web/api/admin and the env platform host.
    for field in ("web_host", "api_host", "admin_host"):
        r = await put_settings(platform, headers, base_domain="example.com", **{field: code_host})
        assert r.status_code == 409, (field, r.text)
        assert code_host in r.json()["detail"]
    monkeypatch.setattr(domains, "env_platform_host", lambda: code_host)
    r = await put_settings(platform, headers, base_domain="example.com")
    assert r.status_code == 409, r.text
    monkeypatch.undo()
    # Clean settings apply, and the code host resolves to B.
    r = await put_settings(platform, headers, base_domain="example.com")
    assert r.status_code == 200, r.text
    assert await resolve(app_engine, code_host) == [(b.id, "active")]


async def test_alias_conflict_warns_and_is_audited(
    platform: httpx.AsyncClient,  # noqa: F811
    restore_settings: None,  # noqa: F811
    admin: Admin,  # noqa: F811
    owner_engine: AsyncEngine,
    app_engine: AsyncEngine,
    two_schools: tuple[School, School],
) -> None:
    """A pre-existing row at the alias host shadows the code link (exact row
    decides; no pattern fallback): creation still succeeds, but the owner
    and status are recorded in the audit and warned in the response.
    Disabled blocks routing; active routes to the other school."""
    a, _b = two_schools
    headers = await sign_in(platform, admin)
    r = await put_settings(platform, headers)  # env base (localhost) only
    assert r.status_code == 200, r.text
    for status in ("disabled", "active"):
        # Predict the next code so the conflicting row can exist first.
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            current = (
                await conn.execute(text("SELECT last_value FROM public.school_code_seq"))
            ).scalar_one()
            nxt = max(int(current), 900_000) + 1
            await conn.execute(text("SELECT setval('public.school_code_seq', :n)"), {"n": nxt - 1})
            alias_host = f"fss{nxt}.localhost"
            await conn.execute(
                text(
                    "INSERT INTO tenant_domains (tenant_id, host, kind, status)"
                    " VALUES (:t, :h, 'platform_subdomain', :status)"
                ),
                {"t": a.id, "h": alias_host, "status": status},
            )
        slug = f"conflict-{uuid4().hex[:10]}"
        r = await platform.post(
            f"{P}/schools", headers=headers, json={"slug": slug, "name": "Conflict"}
        )
        assert r.status_code == 201, r.text
        body = r.json()
        admin.created_tenants.append(UUID(body["school"]["id"]))
        assert body["school"]["school_code"] == f"FSS{nxt}"
        assert alias_host not in body["school"]["domains"]
        assert any(alias_host in w and status in w for w in body["warnings"]), body
        # Exact row decides: disabled -> nobody, active -> the other school.
        expected = [] if status == "disabled" else [(a.id, "active")]
        assert await resolve(app_engine, alias_host) == expected
        async with owner_engine.begin() as conn:
            after = (
                await conn.execute(
                    text(
                        "SELECT after FROM platform_audit_log"
                        " WHERE actor_id = :a AND action = 'school.create'"
                        " AND target = :slug"
                    ),
                    {"a": admin.id, "slug": slug},
                )
            ).scalar_one()
        assert after["code_alias_host"] == alias_host
        assert after["code_alias_created"] is False
        assert after["code_alias_conflict"] == {
            "host": alias_host,
            "owner_tenant_id": str(a.id),
            "status": status,
            "kind": "platform_subdomain",
        }
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            await conn.execute(
                text("DELETE FROM tenant_domains WHERE host = :h"), {"h": alias_host}
            )


async def test_env_alias_only_when_primary_starts_with_slug(
    platform: httpx.AsyncClient,  # noqa: F811
    restore_settings: None,  # noqa: F811
    admin: Admin,  # noqa: F811
    app_engine: AsyncEngine,
) -> None:
    """Fixed-label pattern + env base only (no settings base): no alias is
    minted from portal.<slug>.localhost (neither fssNN.<slug>.localhost nor
    portal.fssNN.localhost), and the response warns instead."""
    headers = await sign_in(platform, admin)
    r = await put_settings(
        platform, headers, base_domain=None, subdomain_pattern="portal.{slug}.{base}"
    )
    assert r.status_code == 200, r.text
    slug = f"envpat-{uuid4().hex[:10]}"
    r = await platform.post(
        f"{P}/schools", headers=headers, json={"slug": slug, "name": "Env Pattern"}
    )
    assert r.status_code == 201, r.text
    body = r.json()
    admin.created_tenants.append(UUID(body["school"]["id"]))
    school = body["school"]
    assert school["primary_host"] == f"portal.{slug}.localhost"
    assert school["domains"] == [f"portal.{slug}.localhost"]
    assert body["warnings"], body
    code = school["school_code"].lower()
    assert await resolve(app_engine, f"{code}.localhost") == []
    assert await resolve(app_engine, f"portal.{code}.localhost") == []
    assert await resolve(app_engine, f"{code}.{slug}.localhost") == []


async def test_sequence_privileges_and_qualified_default(
    owner_engine: AsyncEngine,
) -> None:
    """fss_platform may only draw the next code (USAGE); fss_app and PUBLIC
    get nothing on the sequence, and the column default binds
    public.school_code_seq explicitly."""
    async with owner_engine.begin() as conn:
        row = (
            await conn.execute(
                text(
                    "SELECT"
                    " has_sequence_privilege('fss_platform',"
                    "   'public.school_code_seq', 'USAGE') AS platform_usage,"
                    " has_sequence_privilege('fss_platform',"
                    "   'public.school_code_seq', 'SELECT') AS platform_select,"
                    " has_sequence_privilege('fss_platform',"
                    "   'public.school_code_seq', 'UPDATE') AS platform_update,"
                    " has_sequence_privilege('fss_app',"
                    "   'public.school_code_seq', 'USAGE') AS app_usage,"
                    " has_sequence_privilege('fss_app',"
                    "   'public.school_code_seq', 'SELECT') AS app_select,"
                    " has_sequence_privilege('fss_app',"
                    "   'public.school_code_seq', 'UPDATE') AS app_update,"
                    " has_sequence_privilege('public',"
                    "   'public.school_code_seq', 'USAGE') AS public_usage"
                )
            )
        ).one()
        assert row.platform_usage is True
        assert row.platform_select is False and row.platform_update is False
        assert row.app_usage is False and row.app_select is False
        assert row.app_update is False and row.public_usage is False
        # With public off the search_path, regclass renders qualified: the
        # default really names public.school_code_seq, not a search_path
        # lookup that another schema could shadow.
        await conn.execute(text("SET LOCAL search_path = pg_catalog"))
        expr = (
            await conn.execute(
                text(
                    "SELECT pg_get_expr(d.adbin, d.adrelid) FROM pg_attrdef d"
                    " JOIN pg_class t ON t.oid = d.adrelid"
                    " JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = d.adnum"
                    " WHERE t.relname = 'tenants' AND a.attname = 'school_code'"
                )
            )
        ).scalar_one()
        assert "public.school_code_seq" in expr, expr
