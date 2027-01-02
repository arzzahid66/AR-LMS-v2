"""M6 security hardening: rate limits, TOTP encryption at rest, Sentry scrubbing.

Unit tests use a fake clock / monkeypatched env; integration tests run against the
local database like the rest of the suite. Limiter state is reset per test.
"""

import base64
import secrets
from collections.abc import AsyncIterator, Iterator
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app import auth as school_auth
from app.core import monitoring
from app.core.mailer import OtpEmail, get_mailer
from app.core.passwords import hash_password
from app.core.ratelimit import FixedWindowLimiter
from app.core.tenancy import client_ip
from app.main import app as school_app
from app.platform import auth as platform_auth
from app.platform import totp_crypto
from app.platform.security import current_step, new_totp_secret, totp_code
from app.platform_main import app as platform_app
from scripts.platform_admin import upsert_super_admin
from tests.conftest import TEST_USER_ID, TEST_USERNAME, School, set_context

pytestmark = pytest.mark.anyio

P = "/platform/v1"
SUPER_PASSWORD = "super-secret-99"  # noqa: S105 (test fixture)
_SUPER_HASH = hash_password(SUPER_PASSWORD)


@pytest.fixture(autouse=True)
def _reset_limiters() -> Iterator[None]:
    for limiter in (
        school_auth.FORGOT_PER_IDENTIFIER,
        school_auth.FORGOT_PER_IP,
        school_auth.FORGOT_PER_SCHOOL,
        school_auth.OTP_RESET_PER_IDENTIFIER_IP,
        platform_auth.EMAIL_FAILURES,
        platform_auth.TOTP_FAILURES,
    ):
        limiter.clear()
    yield


@pytest.fixture(autouse=True)
def _no_totp_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("TOTP_ENCRYPTION_KEY", raising=False)
    monkeypatch.delenv("TOTP_ENCRYPTION_KEY_OLD", raising=False)


def _key() -> str:
    return base64.b64encode(secrets.token_bytes(32)).decode()


# ---- limiter (fake clock) ----


def test_limiter_window_and_no_self_extension() -> None:
    now = [1000.0]
    limiter = FixedWindowLimiter(limit=3, window_seconds=60, clock=lambda: now[0])
    assert [limiter.allow("a") for _ in range(3)] == [True, True, True]
    assert limiter.allow("a") is False
    assert limiter.check("a") is False
    assert limiter.check("b") is True  # other keys unaffected
    now[0] += 30
    assert limiter.allow("a") is False  # flood does not extend the window
    assert 0 < limiter.retry_after("a") <= 31
    now[0] += 31  # window from the FIRST hit has ended
    assert limiter.allow("a") is True
    limiter.reset("a")
    assert limiter.check("a") is True


def test_limiter_failure_counting() -> None:
    limiter = FixedWindowLimiter(limit=2, window_seconds=60, clock=lambda: 0.0)
    assert limiter.check("x") is True
    limiter.record("x")
    limiter.record("x")
    assert limiter.check("x") is False


def test_limiter_weighted_hits() -> None:
    # Bulk writes cost more than 1 so they cannot amplify past the
    # limit (question-bank composition, security S3).
    now = [1000.0]
    limiter = FixedWindowLimiter(limit=10, window_seconds=60, clock=lambda: now[0])
    assert limiter.allow("a", weight=7) is True
    assert limiter.allow("a", weight=4) is False  # 7 + 4 > 10, not recorded
    assert limiter.check("a", weight=3) is True
    assert limiter.allow("a", weight=3) is True
    assert limiter.allow("a") is False
    assert 0 < limiter.retry_after("a", weight=4) <= 61
    assert limiter.allow("b", weight=11) is False  # heavier than the limit: never fits
    now[0] += 61
    assert limiter.allow("a", weight=10) is True  # fresh window, exact fit


# ---- trusted client IP ----


class _Req:
    def __init__(self, headers: dict[str, str], peer: str = "203.0.113.9") -> None:
        self.headers = headers

        class _Client:
            host = peer

        self.client = _Client()


def test_client_ip_never_trusts_forwarded_for(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("INTERNAL_TENANT_SECRET", raising=False)
    req = _Req({"x-forwarded-for": "198.51.100.1", "x-internal-client-ip": "198.51.100.2"})
    assert client_ip(req) == "203.0.113.9"  # type: ignore[arg-type]


def test_client_ip_forwarded_only_with_secret(monkeypatch: pytest.MonkeyPatch) -> None:
    secret = "s" * 40
    monkeypatch.setenv("INTERNAL_TENANT_SECRET", secret)
    good = _Req({"x-internal-client-ip": "198.51.100.2", "x-internal-tenant-secret": secret})
    assert client_ip(good) == "198.51.100.2"  # type: ignore[arg-type]
    bad = _Req({"x-internal-client-ip": "198.51.100.2", "x-internal-tenant-secret": "wrong"})
    assert client_ip(bad) == "203.0.113.9"  # type: ignore[arg-type]
    malformed = _Req({"x-internal-client-ip": "not-an-ip", "x-internal-tenant-secret": secret})
    assert client_ip(malformed) == "203.0.113.9"  # type: ignore[arg-type]


# ---- TOTP crypto (unit) ----


def test_totp_crypto_roundtrip_and_legacy(monkeypatch: pytest.MonkeyPatch) -> None:
    secret = new_totp_secret()
    assert totp_crypto.resolve_secret(secret) == secret  # legacy plaintext, no key
    assert totp_crypto.store_form(secret) == (secret, False)  # no key: plaintext, as before
    monkeypatch.setenv("TOTP_ENCRYPTION_KEY", _key())
    stored, encrypted = totp_crypto.store_form(secret)
    assert encrypted and stored.startswith("enc:v1:") and secret not in stored
    assert totp_crypto.resolve_secret(stored) == secret
    assert totp_crypto.needs_migration(secret) is True
    assert totp_crypto.needs_migration(stored) is False


def test_totp_crypto_wrong_or_missing_key_is_safe(monkeypatch: pytest.MonkeyPatch) -> None:
    secret = new_totp_secret()
    monkeypatch.setenv("TOTP_ENCRYPTION_KEY", _key())
    stored, _ = totp_crypto.store_form(secret)
    monkeypatch.setenv("TOTP_ENCRYPTION_KEY", _key())  # wrong key
    assert totp_crypto.resolve_secret(stored) is None
    monkeypatch.delenv("TOTP_ENCRYPTION_KEY")  # key removed entirely
    assert totp_crypto.resolve_secret(stored) is None
    assert totp_crypto.resolve_secret(secret) == secret  # legacy still fine
    monkeypatch.setenv("TOTP_ENCRYPTION_KEY", "not-a-key")  # malformed: encryption off
    assert totp_crypto.encryption_enabled() is False
    assert totp_crypto.store_form(secret) == (secret, False)


def test_totp_crypto_key_rotation(monkeypatch: pytest.MonkeyPatch) -> None:
    secret = new_totp_secret()
    old, new = _key(), _key()
    monkeypatch.setenv("TOTP_ENCRYPTION_KEY", old)
    stored_old, _ = totp_crypto.store_form(secret)
    monkeypatch.setenv("TOTP_ENCRYPTION_KEY", new)
    monkeypatch.setenv("TOTP_ENCRYPTION_KEY_OLD", old)
    assert totp_crypto.resolve_secret(stored_old) == secret
    assert totp_crypto.needs_migration(stored_old) is True


def test_totp_crypto_old_key_only_never_encrypts(monkeypatch: pytest.MonkeyPatch) -> None:
    """SEND BACK medium: OLD is decrypt-only. Old-only must not encrypt new
    secrets (removing OLD at rotation end would strand them) and the CLI
    warning condition (encryption_enabled) must fire."""
    secret = new_totp_secret()
    old = _key()
    monkeypatch.setenv("TOTP_ENCRYPTION_KEY", old)
    stored_old, _ = totp_crypto.store_form(secret)  # encrypted under what becomes OLD
    monkeypatch.delenv("TOTP_ENCRYPTION_KEY")
    monkeypatch.setenv("TOTP_ENCRYPTION_KEY_OLD", old)
    assert totp_crypto.encryption_enabled() is False  # CLI warning fires
    assert totp_crypto.encrypt_secret(secret) is None
    assert totp_crypto.store_form(secret) == (secret, False)  # plaintext, as legacy
    assert totp_crypto.needs_migration(secret) is False  # never re-store under OLD
    assert totp_crypto.needs_migration(stored_old) is False
    assert totp_crypto.resolve_secret(stored_old) == secret  # OLD still decrypts
    # Removing OLD afterwards strands nothing written in the old-only window.
    monkeypatch.delenv("TOTP_ENCRYPTION_KEY_OLD")
    assert totp_crypto.resolve_secret(secret) == secret


def test_totp_crypto_bad_current_with_valid_old(monkeypatch: pytest.MonkeyPatch) -> None:
    """Malformed current + valid OLD: same as old-only - decrypt with OLD,
    encrypt with nothing, warn (encryption_enabled False)."""
    secret = new_totp_secret()
    old = _key()
    monkeypatch.setenv("TOTP_ENCRYPTION_KEY", old)
    stored_old, _ = totp_crypto.store_form(secret)
    monkeypatch.setenv("TOTP_ENCRYPTION_KEY", "not-a-key")
    monkeypatch.setenv("TOTP_ENCRYPTION_KEY_OLD", old)
    assert totp_crypto.encryption_enabled() is False
    assert totp_crypto.store_form(secret) == (secret, False)
    assert totp_crypto.needs_migration(secret) is False
    assert totp_crypto.resolve_secret(stored_old) == secret
    # Fixing the current key resumes encryption + rotation migration.
    monkeypatch.setenv("TOTP_ENCRYPTION_KEY", _key())
    assert totp_crypto.encryption_enabled() is True
    assert totp_crypto.needs_migration(stored_old) is True
    assert totp_crypto.store_form(secret)[1] is True


def test_totp_crypto_hex_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("TOTP_ENCRYPTION_KEY", secrets.token_bytes(32).hex())
    stored, encrypted = totp_crypto.store_form(new_totp_secret())
    assert encrypted and totp_crypto.resolve_secret(stored) is not None


# ---- Sentry scrubber ----


def test_sentry_scrubber() -> None:
    event = {
        "user": {"email": "parent@example.com", "ip_address": "203.0.113.1"},
        "request": {
            "url": "https://school.example.com/api/v1/auth/login?token=abc",
            "data": {"password": "hunter2"},
            "headers": {"Authorization": "Bearer x"},
            "cookies": {"session": "y"},
        },
        "extra": {"guardian_phone": "03001234567", "note": "mail me at a@b.co please"},
        "exception": {"values": [{"type": "ValueError", "value": "bad CNIC 35202-1234567-1"}]},
        "breadcrumbs": {"values": [{"message": "db postgresql://u:p@host/db failed"}]},
    }
    scrubbed = monitoring.scrub_event(event)
    text_out = str(scrubbed)
    for leaked in (
        "parent@example.com",
        "hunter2",
        "Bearer",
        "03001234567",
        "a@b.co",
        "35202-1234567-1",
        "postgresql://",
        "token=abc",
    ):
        assert leaked not in text_out
    assert scrubbed["request"]["url"] == "https://school.example.com/api/v1/auth/login"
    assert scrubbed["exception"]["values"][0]["type"] == "ValueError"  # shape kept


def test_sentry_scrubber_send_back_shapes() -> None:
    """SEND BACK medium: shapes the first scrubber leaked (probe-verified)."""
    opaque = "Ab3_-xY9" * 6  # token_urlsafe(32)-shaped, 48 chars
    argon = "$argon2id$v=19$m=65536,t=3,p=4$c29tZXNhbHQ$RdescudvJCsgt3ub+b+dWRWJTmaaJObG"
    totp_secret = "JBSWY3DPEHPK3PXP" * 2  # base32, 32 chars (test fixture)
    uuid = "550e8400-e29b-41d4-a716-446655440000"
    event = {
        "transaction": f"GET /admin/fees/challans/{uuid}/print",
        "culprit": "login cnic 3520212345671 phone +92 300 1234567",
        "request": {"url": f"https://school.example.com/admin/students/{uuid}?x=1"},
        "exception": {
            "values": [
                {
                    "type": "ValueError",
                    "value": (
                        f"undashed 3520212345671 spaced +92 300 1234567 dashed-phone "
                        f"0300-1234567 token {opaque} hash {argon} totp {totp_secret} "
                        f"grouped JBSW Y3DP EHPK 3PXP id {uuid} "
                        f"uri otpauth://totp/x?secret={totp_secret} enc enc:v1:abcDEF123_-xyz"
                    ),
                }
            ]
        },
        "extra": {"password_hash": argon, "note": "call 0300 1234567"},
    }
    scrubbed = monitoring.scrub_event(event)
    text_out = str(scrubbed)
    for leaked in (
        "3520212345671",
        "+92 300 1234567",
        "0300-1234567",
        "0300 1234567",
        opaque,
        "argon2id",
        totp_secret,
        "JBSW Y3DP",
        uuid,
        "otpauth://",
        "enc:v1:",
    ):
        assert leaked not in text_out, leaked
    assert scrubbed["transaction"] == "GET /admin/fees/challans/[redacted]/print"
    assert scrubbed["request"]["url"] == "https://school.example.com/admin/students/[redacted]"
    assert scrubbed["exception"]["values"][0]["type"] == "ValueError"  # shape kept


def test_sentry_data_collection_all_categories_off(monkeypatch: pytest.MonkeyPatch) -> None:
    """Omitted data_collection categories default to COLLECTING in sentry-sdk
    v3 (graphql/gen_ai/mcp/queues/source lines) - every one must be off."""
    import sys
    import types

    captured: dict[str, object] = {}
    fake = types.SimpleNamespace(
        init=lambda **kw: captured.update(kw),
        set_tag=lambda *a: None,
    )
    monkeypatch.setitem(sys.modules, "sentry_sdk", fake)
    monkeypatch.setenv("SENTRY_DSN", "https://public@example.invalid/1")
    monkeypatch.setattr(monitoring, "_started", False)
    try:
        assert monitoring.init_monitoring("worker") is True
    finally:
        monkeypatch.setattr(monitoring, "_started", False)
    dc = captured["data_collection"]
    assert dc == monitoring.DATA_COLLECTION
    assert dc["graphql"] == {"document": False, "variables": False}
    assert dc["gen_ai"] == {"inputs": False, "outputs": False}
    assert dc["mcp"] == {"inputs": False, "outputs": False}
    assert dc["queues"] is False
    assert dc["frame_context_lines"] == 0
    assert dc["user_info"] is False and dc["database_query_data"] is False
    assert dc["stack_frame_variables"] is False and dc["http_bodies"] == []
    assert captured["before_send"] is monitoring.scrub_event
    assert captured["traces_sample_rate"] == 0.0


def test_sentry_off_without_dsn(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("SENTRY_DSN", raising=False)
    monkeypatch.setattr(monitoring, "_started", False)
    assert monitoring.init_monitoring("worker") is False


# ---- forgot-password limiting (integration) ----


class _Mailer:
    def __init__(self) -> None:
        self.sent: list[OtpEmail] = []

    def send_password_otp(self, email: OtpEmail) -> None:
        self.sent.append(email)


@pytest.fixture
def mailer() -> Iterator[_Mailer]:
    m = _Mailer()
    school_app.dependency_overrides[get_mailer] = lambda: m
    yield m
    school_app.dependency_overrides.pop(get_mailer, None)


async def test_forgot_password_rate_limited_but_generic(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    mailer: _Mailer,
) -> None:
    a, _ = two_schools
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await conn.execute(
            text("UPDATE users SET email = 'admin@example.com' WHERE id = :id"),
            {"id": a.user_id},
        )
    bodies = []
    for _ in range(8):  # identifier limit is 5/hour
        r = await client.post(
            "/api/v1/auth/forgot-password",
            headers={"Host": a.host},
            json={"username": TEST_USERNAME},
        )
        assert r.status_code == 202
        bodies.append(r.json())
    expected = {"detail": "if the account exists, a reset code has been sent to its email"}
    assert bodies == [expected] * 8
    assert len(mailer.sent) == 5  # only the first five produced a code + mail
    # A different username at the same school is not identifier-limited.
    r = await client.post(
        "/api/v1/auth/forgot-password", headers={"Host": a.host}, json={"username": "nobody"}
    )
    assert r.status_code == 202 and len(mailer.sent) == 5


# ---- platform login queue fairness (unit) ----


async def test_login_queue_two_flooding_addresses_cannot_starve_owner() -> None:
    """SEND BACK medium: 2 addresses filling their per-source places must not
    503 the owner. Argon2 concurrency stays bounded at LOGIN_QUEUE.running."""
    import asyncio

    from fastapi import HTTPException

    queue = platform_auth.LOGIN_QUEUE
    assert queue.running == 2  # argon2 bound unchanged
    assert queue.per_source * 2 < queue.per_key  # 2 addresses cannot fill it
    release = asyncio.Event()
    entered: list[str] = []
    running_now = 0
    max_running = 0

    async def hold(source: str) -> None:
        nonlocal running_now, max_running
        async with queue.turn("platform", source):
            entered.append(source)
            running_now += 1
            max_running = max(max_running, running_now)
            await release.wait()
            running_now -= 1

    # Both flooding addresses fill every per-source place they are allowed.
    flood = [
        asyncio.create_task(hold(source))
        for source in ("198.51.100.1", "198.51.100.2")
        for _ in range(queue.per_source)
    ]
    await asyncio.sleep(0.05)
    assert len(entered) == queue.running  # only `running` turns are inside
    # A third request from a flooding address is refused (its cap), ...
    with pytest.raises(HTTPException) as refused:
        async with queue.turn("platform", "198.51.100.1"):
            pass
    assert refused.value.status_code == 503
    # ... but the owner, from another address, is ADMITTED and queues FIFO:
    # it completes once the flood drains, refills cannot jump ahead of it.
    owner = asyncio.create_task(hold("203.0.113.7"))
    await asyncio.sleep(0.05)
    assert not owner.done()  # queued, not refused
    release.set()
    await asyncio.wait_for(asyncio.gather(*flood, owner), timeout=5)
    assert entered[-1] == "203.0.113.7" or "203.0.113.7" in entered
    assert max_running <= queue.running


# ---- platform login limiting + TOTP encryption (integration) ----


@pytest.fixture
async def platform() -> AsyncIterator[httpx.AsyncClient]:
    async with platform_app.router.lifespan_context(platform_app):
        transport = httpx.ASGITransport(app=platform_app)
        async with httpx.AsyncClient(transport=transport, base_url="http://platform") as c:
            yield c


class _Admin:
    def __init__(self, email: str, secret: str) -> None:
        self.id = uuid4()
        self.email = email
        self.secret = secret
        self.last_step = 0

    def code(self) -> str:
        self.last_step = max(current_step(), self.last_step + 1)
        return totp_code(self.secret, self.last_step)


@pytest.fixture
async def admin(owner_engine: AsyncEngine) -> AsyncIterator[_Admin]:
    a = _Admin(f"super-{uuid4().hex[:10]}@test.localhost", new_totp_secret())
    async with owner_engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO super_admins (id, email, password_hash, totp_secret)"
                " VALUES (:id, :e, :h, :t)"
            ),
            {"id": a.id, "e": a.email, "h": _SUPER_HASH, "t": a.secret},
        )
    yield a
    async with owner_engine.begin() as conn:
        await conn.execute(text("DELETE FROM platform_audit_log WHERE actor_id = :a"), {"a": a.id})
        await conn.execute(text("DELETE FROM super_admins WHERE id = :a"), {"a": a.id})


async def _platform_login(client: httpx.AsyncClient, a: _Admin) -> httpx.Response:
    r = await client.post(f"{P}/auth/login", json={"email": a.email, "password": SUPER_PASSWORD})
    assert r.status_code == 200, r.text
    return await client.post(
        f"{P}/auth/totp",
        json={"challenge_token": r.json()["challenge_token"], "code": a.code()},
    )


async def _stored_secret(owner: AsyncEngine, a: _Admin) -> tuple[str, bool]:
    async with owner.connect() as conn:
        row = (
            await conn.execute(
                text("SELECT totp_secret, totp_secret_encrypted FROM super_admins WHERE id = :a"),
                {"a": a.id},
            )
        ).one()
    return row.totp_secret, row.totp_secret_encrypted


async def test_legacy_plaintext_totp_login_without_key(
    platform: httpx.AsyncClient, admin: _Admin, owner_engine: AsyncEngine
) -> None:
    assert (await _platform_login(platform, admin)).status_code == 200
    stored, encrypted = await _stored_secret(owner_engine, admin)
    assert (stored, encrypted) == (admin.secret, False)  # untouched without a key


async def test_legacy_secret_encrypts_on_login_when_key_set(
    platform: httpx.AsyncClient,
    admin: _Admin,
    owner_engine: AsyncEngine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("TOTP_ENCRYPTION_KEY", _key())
    assert (await _platform_login(platform, admin)).status_code == 200
    stored, encrypted = await _stored_secret(owner_engine, admin)
    assert encrypted and stored.startswith("enc:v1:") and admin.secret not in stored
    # And the encrypted secret keeps logging in.
    assert (await _platform_login(platform, admin)).status_code == 200


async def test_wrong_key_fails_generic_without_lockout(
    platform: httpx.AsyncClient,
    admin: _Admin,
    owner_engine: AsyncEngine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("TOTP_ENCRYPTION_KEY", _key())
    assert (await _platform_login(platform, admin)).status_code == 200  # now encrypted
    monkeypatch.setenv("TOTP_ENCRYPTION_KEY", _key())  # wrong key
    for _ in range(6):  # more than the DB lockout threshold: must NOT lock
        r = await platform.post(
            f"{P}/auth/login", json={"email": admin.email, "password": SUPER_PASSWORD}
        )
        assert r.status_code == 200
        r = await platform.post(
            f"{P}/auth/totp",
            json={"challenge_token": r.json()["challenge_token"], "code": admin.code()},
        )
        assert (r.status_code, r.json()) == (401, {"detail": "invalid credentials"})
    async with owner_engine.connect() as conn:
        row = (
            await conn.execute(
                text("SELECT failed_login_count, locked_until FROM super_admins WHERE id = :a"),
                {"a": admin.id},
            )
        ).one()
    assert row.failed_login_count == 0 and row.locked_until is None


async def test_cli_create_and_reset_store_encrypted_when_key_set(
    owner_engine: AsyncEngine, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("TOTP_ENCRYPTION_KEY", _key())
    email = f"cli-{uuid4().hex[:10]}@test.localhost"
    secret = new_totp_secret()
    try:
        async with owner_engine.begin() as conn:
            assert await upsert_super_admin(conn, email, SUPER_PASSWORD, secret)
            assert not await upsert_super_admin(conn, email, SUPER_PASSWORD, secret)
        async with owner_engine.connect() as conn:
            row = (
                await conn.execute(
                    text(
                        "SELECT totp_secret, totp_secret_encrypted FROM super_admins"
                        " WHERE email = :e"
                    ),
                    {"e": email},
                )
            ).one()
        assert row.totp_secret_encrypted and row.totp_secret.startswith("enc:v1:")
        assert totp_crypto.resolve_secret(row.totp_secret) == secret
        new_secret = new_totp_secret()
        async with owner_engine.begin() as conn:
            assert await upsert_super_admin(conn, email, SUPER_PASSWORD, new_secret, reset=True)
        async with owner_engine.connect() as conn:
            stored = (
                await conn.execute(
                    text("SELECT totp_secret FROM super_admins WHERE email = :e"), {"e": email}
                )
            ).scalar_one()
        assert totp_crypto.resolve_secret(stored) == new_secret
    finally:
        async with owner_engine.begin() as conn:
            await conn.execute(text("DELETE FROM super_admins WHERE email = :e"), {"e": email})


async def test_platform_unknown_email_flood_does_not_block_owner(
    platform: httpx.AsyncClient, admin: _Admin
) -> None:
    """SEND BACK medium: no per-IP failure block. 40 unknown-email failures
    from this address (the shared web-server address when IP forwarding is
    off; the old limit was 20) must not block the owner's correct login from
    the same address. Per-email + DB lockout stay authoritative."""
    for i in range(40):
        r = await platform.post(
            f"{P}/auth/login",
            json={"email": f"nobody{i}@example.com", "password": "wrong-wrong-wrong"},
        )
        assert (r.status_code, r.json()) == (401, {"detail": "invalid credentials"})
    assert (await _platform_login(platform, admin)).status_code == 200


async def test_platform_normal_use_not_limited(platform: httpx.AsyncClient, admin: _Admin) -> None:
    for _ in range(2):  # a couple of typos, then success - twice over
        r = await platform.post(
            f"{P}/auth/login", json={"email": admin.email, "password": "typo-typo-typo"}
        )
        assert r.status_code == 401
    assert (await _platform_login(platform, admin)).status_code == 200
    assert (await _platform_login(platform, admin)).status_code == 200
