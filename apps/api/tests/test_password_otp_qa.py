"""QA probes for forgot-password OTP (2027-01-02): edges the slice tests did
not cover — admin coalesce/template, staff-over-guardian priority, disabled
mid-flight, same username+email in two schools, attempt-cap boundary, weak
variants, username/email collision, forgot rate limit keeping the last code,
locked/must-change accounts, blank identifiers."""

from collections.abc import Iterator
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.mailer import OtpEmail, get_mailer
from app.core.passwords import hash_password
from app.main import app
from tests.conftest import TEST_PASSWORD, TEST_USER_ID, School, set_context

pytestmark = pytest.mark.anyio

NEW_PASSWORD = "qa-brand-new-pass-7"  # noqa: S105 (test fixture)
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


async def _reset(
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


async def _login(
    client: httpx.AsyncClient, school: School, username: str, password: str
) -> httpx.Response:
    return await client.post(
        "/api/v1/auth/login",
        headers={"Host": school.host},
        json={"username": username, "password": password},
    )


def _wrong(code: str) -> str:
    return ("0" if code[0] != "0" else "1") + code[1:]


async def _exec(owner: AsyncEngine, school: School, sql: str, **params: object) -> None:
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        await conn.execute(text(sql), params)


async def test_admin_coalesce_staff_email_and_platform_template(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    mailer: CapturingMailer,
) -> None:
    a, _ = two_schools  # fixture user `staff` is the school admin, no login email
    await _exec(
        owner_engine,
        a,
        "INSERT INTO staff (user_id, branch_id, employee_no, name, email)"
        " VALUES (:u, :b, 'E-9', 'Admin', 'admin-staff@example.com')",
        u=a.user_id,
        b=a.branch_ids[0],
    )
    assert (await _forgot(client, a, "staff")).status_code == 202
    sent = mailer.sent[-1]
    assert sent.to == "admin-staff@example.com"
    assert sent.platform is True and sent.brand_name == "FSS LMS"
    # Login email, once set, wins for the admin too.
    await _exec(
        owner_engine,
        a,
        "UPDATE users SET email = 'admin-login@example.com' WHERE id = :id",
        id=a.user_id,
    )
    await _forgot(client, a, "admin-staff@example.com")
    assert mailer.sent[-1].to == "admin-login@example.com"
    assert mailer.sent[-1].platform is True


async def test_staff_email_beats_guardian_and_blank_login_email_falls_through(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    mailer: CapturingMailer,
) -> None:
    a, _ = two_schools
    uid = await _add_user(owner_engine, a, "both1", email="   ")  # blank = no email
    await _exec(
        owner_engine,
        a,
        "INSERT INTO staff (user_id, branch_id, employee_no, name, email)"
        " VALUES (:u, :b, 'E-2', 'Both', '  staff-pad@example.com  ')",
        u=uid,
        b=a.branch_ids[0],
    )
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        family_id = (
            await conn.execute(
                text("INSERT INTO families (family_no) VALUES ('FAM-2') RETURNING id")
            )
        ).scalar_one()
        await conn.execute(
            text(
                "INSERT INTO guardians (family_id, user_id, first_name, relation, email)"
                " VALUES (:f, :u, 'Both', 'father', 'guardian2@example.com')"
            ),
            {"f": family_id, "u": uid},
        )
    # Resolving by the guardian address still sends to the staff address, trimmed.
    assert (await _forgot(client, a, "guardian2@example.com")).status_code == 202
    assert [m.to for m in mailer.sent] == ["staff-pad@example.com"]


async def test_disabled_account_gets_no_code_and_live_code_dies_on_disable(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    mailer: CapturingMailer,
) -> None:
    a, _ = two_schools
    uid = await _add_user(owner_engine, a, "gone1", email="gone@example.com")
    await _forgot(client, a, "gone1")
    code = mailer.sent[-1].code
    await _exec(owner_engine, a, "UPDATE users SET status = 'disabled' WHERE id = :id", id=uid)
    resp = await _reset(client, a, "gone1", code)
    assert resp.status_code == 400 and resp.json() == GENERIC
    # Forgot while disabled: same 202, no new mail.
    assert (await _forgot(client, a, "gone1")).status_code == 202
    assert len(mailer.sent) == 1
    # Password untouched: re-enable and the old password still logs in.
    await _exec(owner_engine, a, "UPDATE users SET status = 'active' WHERE id = :id", id=uid)
    assert (await _login(client, a, "gone1", TEST_PASSWORD)).status_code == 200


async def test_same_username_and_email_in_two_schools_stay_separate(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    mailer: CapturingMailer,
) -> None:
    a, b = two_schools
    await _add_user(owner_engine, a, "twin", email="twin@example.com")
    await _add_user(owner_engine, b, "twin", email="twin@example.com")
    await _forgot(client, a, "twin@example.com")
    code_a = mailer.sent[-1].code
    # A's code on B's host (where the same username+email exists): generic, B intact.
    resp = await _reset(client, b, "twin", code_a)
    assert resp.status_code == 400 and resp.json() == GENERIC
    assert (await _login(client, b, "twin", TEST_PASSWORD)).status_code == 200
    # B's own code resets B only; A's code still resets A afterwards.
    await _forgot(client, b, "twin")
    code_b = mailer.sent[-1].code
    assert (await _reset(client, b, "twin", code_b)).status_code == 200
    assert (await _login(client, a, "twin", TEST_PASSWORD)).status_code == 200
    assert (await _reset(client, a, "twin", code_a, "qa-other-new-pass-8")).status_code == 200
    assert (await _login(client, a, "twin", "qa-other-new-pass-8")).status_code == 200


async def test_four_wrong_then_right_works_and_weak_variants_keep_code(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    mailer: CapturingMailer,
) -> None:
    a, _ = two_schools
    await _add_user(owner_engine, a, "edge1", email="edge@example.com")
    await _forgot(client, a, "edge1")
    code = mailer.sent[-1].code
    for _ in range(4):  # one below the cap
        assert (await _reset(client, a, "edge1", _wrong(code))).status_code == 400
    # Weak variants after the right code: told why, code not consumed.
    resp = await _reset(client, a, "edge1", code, "short1")
    assert resp.status_code == 400
    assert resp.json() == {"detail": "password must be at least 10 characters"}
    resp = await _reset(client, a, "edge1", code, "edge1-forever-pass")
    assert resp.json() == {"detail": "password must not contain the username"}
    # Identifier case/whitespace-insensitive on reset, code still alive.
    assert (await _reset(client, a, "  EDGE@Example.COM ", code)).status_code == 200


async def test_username_match_wins_over_another_accounts_email(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    mailer: CapturingMailer,
) -> None:
    a, _ = two_schools
    await _add_user(owner_engine, a, "shared@example.com", email="x-owner@example.com")
    await _add_user(owner_engine, a, "yuser", email="shared@example.com")
    await _forgot(client, a, "shared@example.com")
    assert mailer.sent[-1].to == "x-owner@example.com"
    assert mailer.sent[-1].username == "shared@example.com"
    code = mailer.sent[-1].code
    assert (await _reset(client, a, "shared@example.com", code)).status_code == 200
    # The other account is untouched.
    assert (await _login(client, a, "yuser", TEST_PASSWORD)).status_code == 200


async def test_forgot_rate_limit_sixth_sends_nothing_and_last_code_survives(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    mailer: CapturingMailer,
) -> None:
    a, _ = two_schools
    await _add_user(owner_engine, a, "spam1", email="spam@example.com")
    for _ in range(5):
        assert (await _forgot(client, a, "spam1")).status_code == 202
    assert len(mailer.sent) == 5
    last = mailer.sent[-1].code
    resp = await _forgot(client, a, "spam1")  # 6th within the hour
    assert resp.status_code == 202 and len(mailer.sent) == 5
    # The limited request minted nothing, so the 5th code is still usable.
    assert (await _reset(client, a, "spam1", last)).status_code == 200


async def test_locked_must_change_account_resets_and_logs_in_clean(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    mailer: CapturingMailer,
) -> None:
    a, _ = two_schools
    uid = await _add_user(owner_engine, a, "locked1", email="locked@example.com")
    await _exec(
        owner_engine,
        a,
        "UPDATE users SET locked_until = now() + interval '1 hour',"
        " must_change_password = true, failed_login_count = 9 WHERE id = :id",
        id=uid,
    )
    await _forgot(client, a, "locked1")
    assert (await _reset(client, a, "locked1", mailer.sent[-1].code)).status_code == 200
    resp = await _login(client, a, "locked1", NEW_PASSWORD)
    assert resp.status_code == 200 and resp.json()["must_change_password"] is False


async def test_blank_and_malformed_inputs_are_generic_or_422(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    mailer: CapturingMailer,
) -> None:
    a, _ = two_schools
    await _add_user(owner_engine, a, "blank1", email="blank@example.com")
    resp = await _forgot(client, a, "   ")
    assert resp.status_code == 202 and mailer.sent == []
    resp = await _reset(client, a, "   ", "123456")
    assert resp.status_code == 400 and resp.json() == GENERIC
    for bad_code in ("12345", "1234567", "12 3456", "abcdef", "１２３４５６"):
        assert (await _reset(client, a, "blank1", bad_code)).status_code == 422, bad_code
    assert (await _forgot(client, a, "x" * 255)).status_code == 422
    assert mailer.sent == []


async def test_shared_family_email_resolves_nobody_username_still_works(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    mailer: CapturingMailer,
) -> None:
    """Two logins, one mailbox (two parents): the shared email is ambiguous and
    mails nothing; each account still resets by username into that inbox."""
    a, _ = two_schools
    await _add_user(owner_engine, a, "dad1", email="family@example.com")
    await _add_user(owner_engine, a, "mum1", email="family@example.com")
    assert (await _forgot(client, a, "family@example.com")).status_code == 202
    assert mailer.sent == []
    resp = await _reset(client, a, "family@example.com", "123456")
    assert resp.status_code == 400 and resp.json() == GENERIC
    for username in ("dad1", "mum1"):
        await _forgot(client, a, username)
        assert mailer.sent[-1].username == username
        assert mailer.sent[-1].to == "family@example.com"
        assert (await _reset(client, a, username, mailer.sent[-1].code)).status_code == 200


async def test_malformed_stored_email_gets_no_code(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    mailer: CapturingMailer,
) -> None:
    """Free-text stored emails: a comma/display-name form must not mail a
    second recipient (security fix); same generic 202, no code minted."""
    a, _ = two_schools
    await _add_user(owner_engine, a, "comma1", email="comma@example.com, other@example.com")
    await _add_user(owner_engine, a, "named1", email="Named <named@example.com>")
    for username in ("comma1", "named1"):
        assert (await _forgot(client, a, username)).status_code == 202
    assert mailer.sent == []


async def test_resend_after_expiry_mints_a_working_code(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    mailer: CapturingMailer,
) -> None:
    a, _ = two_schools
    await _add_user(owner_engine, a, "slow1", email="slow@example.com")
    await _forgot(client, a, "slow1")
    old = mailer.sent[-1].code
    await _exec(owner_engine, a, "UPDATE password_reset_otps SET expires_at = now()")
    resp = await _reset(client, a, "slow1", old)
    assert resp.status_code == 400 and resp.json() == GENERIC
    await _forgot(client, a, "slow1")  # resend
    new = mailer.sent[-1].code
    if new != old:
        assert (await _reset(client, a, "slow1", old)).status_code == 400
    assert (await _reset(client, a, "slow1", new)).status_code == 200
