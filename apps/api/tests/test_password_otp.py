"""Forgot-password email OTP: coalesced destination, templates, attempt cap,
expiry, single use, rate limit, and the env-only SMTP mailer (unit)."""

import smtplib
from collections.abc import Iterator
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core import mailer as mailer_module
from app.core.config import Settings
from app.core.mailer import (
    DevLogMailer,
    NotConfiguredMailer,
    OtpEmail,
    SmtpMailer,
    SmtpTransport,
    build_otp_message,
    get_mailer,
    smtp_missing,
)
from app.core.passwords import hash_password
from app.main import app
from tests.conftest import TEST_PASSWORD, TEST_USER_ID, School, set_context

pytestmark = pytest.mark.anyio

NEW_PASSWORD = "brand-new-pass-42"  # noqa: S105 (test fixture)
_HASH = hash_password(TEST_PASSWORD)
GENERIC = {"detail": "invalid or expired code"}


class CapturingMailer:
    def __init__(self) -> None:
        self.sent: list[OtpEmail] = []

    def send_password_otp(self, email: OtpEmail) -> None:
        self.sent.append(email)


@pytest.fixture
def mailer() -> Iterator[CapturingMailer]:
    m = CapturingMailer()
    app.dependency_overrides[get_mailer] = lambda: m
    yield m
    app.dependency_overrides.pop(get_mailer, None)


async def _add_user(
    owner: AsyncEngine, school: School, username: str, email: str | None = None
) -> UUID:
    uid = uuid4()
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        await conn.execute(
            text("INSERT INTO users (id, username, email, password_hash) VALUES (:id, :u, :e, :h)"),
            {"id": uid, "u": username, "e": email, "h": _HASH},
        )
    return uid


async def _forgot(client: httpx.AsyncClient, school: School, identifier: str) -> httpx.Response:
    return await client.post(
        "/api/v1/auth/forgot-password",
        headers={"Host": school.host},
        json={"username": identifier},
    )


async def _reset_otp(
    client: httpx.AsyncClient,
    school: School,
    identifier: str,
    code: str,
    password: str = NEW_PASSWORD,
) -> httpx.Response:
    return await client.post(
        "/api/v1/auth/reset-password-otp",
        headers={"Host": school.host},
        json={"username": identifier, "code": code, "new_password": password},
    )


def _wrong(code: str) -> str:
    return ("0" if code[0] != "0" else "1") + code[1:]


# ---- destination coalesce + templates (integration) ----


async def test_teacher_code_goes_to_staff_email_with_school_brand(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    mailer: CapturingMailer,
) -> None:
    a, _ = two_schools
    uid = await _add_user(owner_engine, a, "teacher1")  # login has no email
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await conn.execute(
            text(
                "INSERT INTO staff (user_id, branch_id, employee_no, name, email)"
                " VALUES (:u, :b, 'E-1', 'Teacher One', 'teacher@example.com')"
            ),
            {"u": uid, "b": a.branch_ids[0]},
        )
    assert (await _forgot(client, a, "teacher1")).status_code == 202
    assert len(mailer.sent) == 1
    sent = mailer.sent[0]
    assert sent.to == "teacher@example.com"
    assert sent.platform is False
    assert sent.brand_name == f"School {a.slug}"  # tenant template: school name
    assert sent.primary_color == "#123456"  # fixture branding colour
    # The same account resolves by its staff email, case-insensitively.
    assert (await _forgot(client, a, "TEACHER@Example.com")).status_code == 202
    assert len(mailer.sent) == 2 and mailer.sent[1].username == "teacher1"


async def test_parent_code_goes_to_guardian_email_users_email_wins(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    mailer: CapturingMailer,
) -> None:
    a, _ = two_schools
    uid = await _add_user(owner_engine, a, "parent1")
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        family_id = (
            await conn.execute(
                text("INSERT INTO families (family_no) VALUES ('FAM-1') RETURNING id")
            )
        ).scalar_one()
        await conn.execute(
            text(
                "INSERT INTO guardians (family_id, user_id, first_name, relation, email)"
                " VALUES (:f, :u, 'Parent', 'father', 'guardian@example.com')"
            ),
            {"f": family_id, "u": uid},
        )
    await _forgot(client, a, "parent1")
    assert [m.to for m in mailer.sent] == ["guardian@example.com"]
    assert mailer.sent[0].platform is False
    # Once the login itself has an email, it wins over the guardian address.
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await conn.execute(
            text("UPDATE users SET email = 'login@example.com' WHERE id = :id"), {"id": uid}
        )
    await _forgot(client, a, "guardian@example.com")  # still resolves the account
    assert mailer.sent[-1].to == "login@example.com"


async def test_unknown_and_no_email_same_202_no_mail(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    mailer: CapturingMailer,
) -> None:
    a, _ = two_schools
    await _add_user(owner_engine, a, "noemail")
    bodies = []
    for identifier in ("nobody", "nobody@example.com", "noemail"):
        resp = await _forgot(client, a, identifier)
        assert resp.status_code == 202
        bodies.append(resp.json())
    assert bodies == [bodies[0]] * 3
    assert mailer.sent == []
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id)
        count = (await conn.execute(text("SELECT count(*) FROM password_reset_otps"))).scalar_one()
    assert count == 0


async def test_send_failure_still_202_and_code_stored(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
) -> None:
    class ExplodingMailer:
        def send_password_otp(self, email: OtpEmail) -> None:
            raise smtplib.SMTPException("boom")

    a, _ = two_schools
    await _add_user(owner_engine, a, "teacher1", email="teacher@example.com")
    app.dependency_overrides[get_mailer] = lambda: ExplodingMailer()
    try:
        resp = await _forgot(client, a, "teacher1")
    finally:
        app.dependency_overrides.pop(get_mailer, None)
    assert resp.status_code == 202
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id)
        count = (await conn.execute(text("SELECT count(*) FROM password_reset_otps"))).scalar_one()
    assert count == 1  # the code committed; only delivery failed


# ---- reset with the code ----


async def _teacher_with_code(
    client: httpx.AsyncClient,
    owner: AsyncEngine,
    school: School,
    mailer: CapturingMailer,
) -> str:
    await _add_user(owner, school, "teacher1", email="teacher@example.com")
    await _forgot(client, school, "teacher1")
    return mailer.sent[-1].code


async def test_otp_reset_success_revokes_sessions_and_is_single_use(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    mailer: CapturingMailer,
) -> None:
    a, b = two_schools
    code = await _teacher_with_code(client, owner_engine, a, mailer)
    session = (
        await client.post(
            "/api/v1/auth/login",
            headers={"Host": a.host},
            json={"username": "teacher1", "password": TEST_PASSWORD},
        )
    ).json()
    # A's code on B's host: same generic 400, nothing revealed.
    resp = await _reset_otp(client, b, "teacher1", code)
    assert resp.status_code == 400 and resp.json() == GENERIC
    # Reset by email identifier works too.
    resp = await _reset_otp(client, a, "teacher@example.com", code)
    assert resp.status_code == 200 and resp.json() == {"detail": "password updated"}
    # Reuse fails generically.
    resp = await _reset_otp(client, a, "teacher1", code, "another-new-pass-9")
    assert resp.status_code == 400 and resp.json() == GENERIC
    # Old session is revoked; new password logs in.
    resp = await client.post(
        "/api/v1/auth/refresh",
        headers={"Host": a.host},
        json={"refresh_token": session["refresh_token"]},
    )
    assert resp.status_code == 401
    resp = await client.post(
        "/api/v1/auth/login",
        headers={"Host": a.host},
        json={"username": "teacher1", "password": NEW_PASSWORD},
    )
    assert resp.status_code == 200


async def test_new_code_invalidates_the_old_one(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    mailer: CapturingMailer,
) -> None:
    a, _ = two_schools
    first = await _teacher_with_code(client, owner_engine, a, mailer)
    await _forgot(client, a, "teacher1")
    second = mailer.sent[-1].code
    if first != second:  # 1-in-a-million collision would make this moot
        resp = await _reset_otp(client, a, "teacher1", first)
        assert resp.status_code == 400 and resp.json() == GENERIC
    assert (await _reset_otp(client, a, "teacher1", second)).status_code == 200


async def test_wrong_code_attempts_cap_kills_the_code(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    mailer: CapturingMailer,
) -> None:
    a, _ = two_schools
    code = await _teacher_with_code(client, owner_engine, a, mailer)
    for _ in range(5):
        resp = await _reset_otp(client, a, "teacher1", _wrong(code))
        assert resp.status_code == 400 and resp.json() == GENERIC
    # The cap-th miss killed it: even the right code now fails.
    resp = await _reset_otp(client, a, "teacher1", code)
    assert resp.status_code == 400 and resp.json() == GENERIC
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id)
        row = (await conn.execute(text("SELECT attempts, used_at FROM password_reset_otps"))).one()
    assert row.attempts == 5 and row.used_at is not None


async def test_expired_code_and_unknown_user_are_generic(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    mailer: CapturingMailer,
) -> None:
    a, _ = two_schools
    code = await _teacher_with_code(client, owner_engine, a, mailer)
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await conn.execute(text("UPDATE password_reset_otps SET expires_at = now()"))
    for identifier, presented in (("teacher1", code), ("nobody", code), ("nobody", "123456")):
        resp = await _reset_otp(client, a, identifier, presented)
        assert resp.status_code == 400 and resp.json() == GENERIC
    # Malformed code shape is a validation error, never a guess.
    resp = await _reset_otp(client, a, "teacher1", "12345")
    assert resp.status_code == 422


async def test_weak_password_does_not_consume_the_code(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    mailer: CapturingMailer,
) -> None:
    a, _ = two_schools
    code = await _teacher_with_code(client, owner_engine, a, mailer)
    # Wrong code + weak password: generic (weakness is only told after the code).
    resp = await _reset_otp(client, a, "teacher1", _wrong(code), "password123")
    assert resp.status_code == 400 and resp.json() == GENERIC
    resp = await _reset_otp(client, a, "teacher1", code, "password123")
    assert resp.status_code == 400 and resp.json() == {"detail": "password is too common"}
    # The code is still usable with a better password.
    assert (await _reset_otp(client, a, "teacher1", code)).status_code == 200


async def test_reset_rate_limit_blocks_even_the_right_code(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    mailer: CapturingMailer,
) -> None:
    a, _ = two_schools
    code = await _teacher_with_code(client, owner_engine, a, mailer)
    for _ in range(2):  # two codes x 5 misses = 10 failures = the limit
        for _ in range(5):
            assert (await _reset_otp(client, a, "teacher1", _wrong(code))).status_code == 400
        await _forgot(client, a, "teacher1")
        code = mailer.sent[-1].code
    resp = await _reset_otp(client, a, "teacher1", code)
    assert resp.status_code == 400 and resp.json() == GENERIC


async def test_shared_email_is_ambiguous_username_still_works(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    mailer: CapturingMailer,
) -> None:
    a, _ = two_schools
    await _add_user(owner_engine, a, "father1", "family@example.com")
    await _add_user(owner_engine, a, "mother1", "Family@example.com")
    # The shared email resolves to nobody: no mail, no code, same 202.
    assert (await _forgot(client, a, "family@example.com")).status_code == 202
    assert mailer.sent == []
    resp = await _reset_otp(client, a, "family@example.com", "123456")
    assert resp.status_code == 400 and resp.json() == GENERIC
    # By username the code still goes to the shared inbox and resets that user.
    assert (await _forgot(client, a, "mother1")).status_code == 202
    assert [m.username for m in mailer.sent] == ["mother1"]
    resp = await _reset_otp(client, a, "mother1", mailer.sent[0].code)
    assert resp.status_code == 200


async def test_comma_email_mints_no_code(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    mailer: CapturingMailer,
) -> None:
    a, _ = two_schools
    await _add_user(owner_engine, a, "victim1", "victim@example.com, evil@example.com")
    assert (await _forgot(client, a, "victim1")).status_code == 202
    assert mailer.sent == []
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id)
        count = (await conn.execute(text("SELECT count(*) FROM password_reset_otps"))).scalar_one()
    assert count == 0


# ---- mailer + config (unit, no DB) ----


def _settings(**overrides: Any) -> Settings:
    base: dict[str, Any] = {
        "database_url": "postgresql://unused",
        "jwt_secret": "x" * 32,
        "app_env": "production",  # the test shell exports APP_ENV=local
    }
    return Settings(**{**base, **overrides})


def _otp(**overrides: Any) -> OtpEmail:
    base: dict[str, Any] = {
        "to": "teacher@example.com",
        "username": "teacher1",
        "code": "123456",
        "expires_minutes": 10,
        "brand_name": "Fatima School & College",
        "primary_color": "#123456",
        "platform": False,
    }
    return OtpEmail(**{**base, **overrides})


def test_smtp_missing_partial_config() -> None:
    assert smtp_missing(_settings()) == ["SMTP_HOST", "SMTP_FROM_EMAIL"]
    assert smtp_missing(_settings(smtp_host="smtp.example.com")) == ["SMTP_FROM_EMAIL"]
    # Username without password (or the reverse) is partial, not configured.
    both = {"smtp_host": "smtp.example.com", "smtp_from_email": "no-reply@example.com"}
    assert smtp_missing(_settings(**both, smtp_username="u")) == ["SMTP_PASSWORD"]
    assert smtp_missing(_settings(**both, smtp_password="p")) == [  # noqa: S106 (test)
        "SMTP_USERNAME"
    ]
    assert smtp_missing(_settings(**both)) == []  # unauthenticated relay
    assert smtp_missing(_settings(**both, smtp_username="u", smtp_password="p")) == []  # noqa: S106
    # Blank strings count as unset.
    assert smtp_missing(_settings(smtp_host=" ", smtp_from_email="")) != []


def test_get_mailer_selection(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(mailer_module, "get_settings", lambda: _settings(app_env="local"))
    assert isinstance(get_mailer(), DevLogMailer)
    monkeypatch.setattr(mailer_module, "get_settings", lambda: _settings())
    assert isinstance(get_mailer(), NotConfiguredMailer)
    configured = _settings(smtp_host="smtp.example.com", smtp_from_email="no-reply@example.com")
    monkeypatch.setattr(mailer_module, "get_settings", lambda: configured)
    assert isinstance(get_mailer(), SmtpMailer)


def test_config_validation() -> None:
    _settings(smtp_host="only-host").check_safe_to_start()  # partial must not crash boot
    for bad in (
        {"password_otp_minutes": 4},
        {"password_otp_minutes": 11},
        {"smtp_security": "bogus"},
        {"smtp_port": 0},
        {"smtp_timeout_seconds": 0},
    ):
        with pytest.raises(RuntimeError):
            _settings(**bad).check_safe_to_start()
    _settings(password_otp_minutes=5).check_safe_to_start()
    _settings(password_otp_minutes=10).check_safe_to_start()


def test_tenant_message_branding_and_escaping() -> None:
    email = _otp(brand_name='Evil <script>alert(1)</script> "School"')
    message = build_otp_message(email, "no-reply@example.com", None)
    assert "no-reply@example.com" in str(message["From"])
    assert "Evil" in str(message["From"])  # school name is the display name
    assert message["To"] == "teacher@example.com"
    assert "123456" not in str(message["Subject"])
    text_body = message.get_body(("plain",)).get_content()  # type: ignore[union-attr]
    html_body = message.get_body(("html",)).get_content()  # type: ignore[union-attr]
    assert "123456" in text_body and "10 minutes" in text_body
    assert "ignore this email" in text_body
    assert "123456" in html_body and "#123456" in html_body
    assert "<script>" not in html_body and "&lt;script&gt;" in html_body


def test_platform_message_and_from_name_override() -> None:
    email = _otp(brand_name="FSS LMS", platform=True, username="admin")
    message = build_otp_message(email, "no-reply@example.com", None)
    assert "FSS LMS" in str(message["From"])
    assert "school admin account" in message.get_body(("plain",)).get_content()  # type: ignore[union-attr]
    # An operator-set SMTP_FROM_NAME wins over the brand display name.
    message = build_otp_message(email, "no-reply@example.com", "Fixed Sender")
    assert "Fixed Sender" in str(message["From"])


def test_message_rejects_multi_or_display_name_recipient() -> None:
    # Stored emails are free text: a comma form must not mail a 2nd recipient.
    for bad in (
        "a@example.com, evil@example.com",
        "Name <a@example.com>",
        "a@example.com\nBcc: e@x.com",
    ):
        with pytest.raises(ValueError, match="one bare email"):
            build_otp_message(_otp(to=bad), "no-reply@example.com", None)
    with pytest.raises(ValueError, match="one bare email"):
        build_otp_message(_otp(), "no-reply@example.com, evil@example.com", None)


def test_invalid_colour_falls_back() -> None:
    message = build_otp_message(_otp(primary_color="red;evil"), "no-reply@example.com", None)
    html_body = message.get_body(("html",)).get_content()  # type: ignore[union-attr]
    assert "red;evil" not in html_body


class _FakeSmtp:
    instances: list["_FakeSmtp"] = []

    def __init__(self, host: str, port: int, timeout: float, context: Any = None) -> None:
        self.host, self.port, self.timeout = host, port, timeout
        self.calls: list[str] = []
        _FakeSmtp.instances.append(self)

    def __enter__(self) -> "_FakeSmtp":
        return self

    def __exit__(self, *exc: object) -> None:
        return None

    def ehlo(self) -> None:
        self.calls.append("ehlo")

    def starttls(self, context: Any = None) -> None:
        self.calls.append("starttls")

    def login(self, username: str, password: str) -> None:
        self.calls.append(f"login:{username}")

    def send_message(self, message: Any) -> None:
        self.calls.append("send")


def test_smtp_transport_starttls_login(monkeypatch: pytest.MonkeyPatch) -> None:
    _FakeSmtp.instances.clear()
    monkeypatch.setattr(smtplib, "SMTP", _FakeSmtp)
    settings = _settings(
        smtp_host="smtp.example.com",
        smtp_port=587,
        smtp_username="mailer",
        smtp_password="secret-value",  # noqa: S106 (test fixture)
        smtp_from_email="no-reply@example.com",
    )
    SmtpTransport(settings).send(build_otp_message(_otp(), "no-reply@example.com", None))
    fake = _FakeSmtp.instances[0]
    assert (fake.host, fake.port) == ("smtp.example.com", 587)
    assert fake.calls == ["ehlo", "starttls", "ehlo", "login:mailer", "send"]


def test_smtp_transport_ssl_and_none(monkeypatch: pytest.MonkeyPatch) -> None:
    _FakeSmtp.instances.clear()
    monkeypatch.setattr(smtplib, "SMTP_SSL", _FakeSmtp)
    monkeypatch.setattr(smtplib, "SMTP", _FakeSmtp)
    base = {"smtp_host": "smtp.example.com", "smtp_from_email": "no-reply@example.com"}
    message = build_otp_message(_otp(), "no-reply@example.com", None)
    SmtpTransport(_settings(**base, smtp_security="ssl", smtp_port=465)).send(message)
    assert _FakeSmtp.instances[-1].calls == ["ehlo", "send"]  # no login: no username
    SmtpTransport(_settings(**base, smtp_security="none", smtp_port=25)).send(message)
    assert _FakeSmtp.instances[-1].calls == ["ehlo", "send"]

def test_smtp_aliases_and_formats(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("SMTP_USER", '"user@example.com"')
    monkeypatch.setenv("SMTP_FROM", '"FSS LMS <no-reply@example.com>"')
    monkeypatch.setenv("SMTP_HOST", '"smtp.example.com"')
    monkeypatch.setenv("SMTP_PORT", '"587"')
    monkeypatch.setenv("SMTP_PASSWORD", '"abcd efgh ijkl mnop"')
    monkeypatch.setenv("SMTP_SECURITY", '"tls"')
    s = _settings()
    assert s.smtp_username == "user@example.com"
    assert s.smtp_from_email == "FSS LMS <no-reply@example.com>"
    assert s.smtp_port == 587 and s.smtp_security == "starttls"
    assert s.smtp_password is not None
    assert s.smtp_password.get_secret_value() == "abcdefghijklmnop"
    message = build_otp_message(_otp(), s.smtp_from_email or "", None)
    assert "no-reply@example.com" in str(message["From"])
