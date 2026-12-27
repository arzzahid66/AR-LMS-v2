"""Super admin login: password step -> TOTP step (2FA is mandatory) -> access token.

There is no signup: super admins are created by `python -m scripts.platform_admin`, which
prints the TOTP secret once.

Anti-enumeration / anti-brute-force (M6):
- Unknown email, wrong password/code, disabled and LOCKED accounts all return the same
  generic 401 (the old locked-email 429 told an attacker the email exists).
- The authoritative controls are per-account: the database lockout (5 failures ->
  15 min, settings) plus per-email / per-admin failure limiters (core/ratelimit.py,
  per process) sitting above it. There is deliberately NO per-IP failure block:
  the platform has a handful of admins, and when IP forwarding is off every
  visitor shares the web server's address (likewise NAT), so a per-IP block let
  20 unknown-email failures lock the owner out for 15 minutes, repeatably
  (security review SEND BACK). An unknown-email flood now only spends bounded
  queue turns; it cannot block the owner's address or account.
- Both steps wait in a FairQueue BEFORE any database connection is taken, so
  argon2 concurrency is bounded (2 at once) and a flood queues/refuses (503)
  instead of starving the pool. Cheap checks that need no hashing - the
  per-email/per-admin failure limiters and challenge-token decoding - run
  BEFORE the queue, so a same-identifier flood fast-fails generic and never
  occupies queue places the owner needs. Client IP (audit + queue fairness) is
  the peer address, or the web server's forwarded visitor address only when
  INTERNAL_TENANT_SECRET proves it (core/tenancy.client_ip); X-Forwarded-For
  is never trusted.
- TOTP secrets may be encrypted at rest (platform/totp_crypto.py): legacy plaintext
  keeps working, a successful login re-encrypts when a key is configured, and an
  undecryptable secret fails generic without counting toward the lockout.
"""

import logging
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_sessionmaker
from app.core.gate import FairQueue
from app.core.passwords import MAX_LENGTH, burn_verify_time, verify_password_async
from app.core.ratelimit import FixedWindowLimiter
from app.core.schemas import ApiError
from app.core.tenancy import client_ip, set_platform_context
from app.platform import totp_crypto
from app.platform.config import get_platform_settings
from app.platform.security import (
    CurrentPlatformDB,
    PlatformDB,
    create_access_token,
    create_challenge_token,
    decode_challenge_token,
    matching_step,
)

logger = logging.getLogger("app.platform.auth")

router = APIRouter(prefix="/platform/v1/auth", tags=["platform-auth"])

INVALID = "invalid credentials"
FAILURES: dict[int | str, dict[str, object]] = {
    401: {"model": ApiError, "description": "Invalid credentials or code"},
    503: {"model": ApiError, "description": "Too many sign-ins at once (see Retry-After)"},
}

# Bounded argon2/TOTP concurrency: 2 at once in this process (argon2 verify is
# ~0.2 s and memory-heavy), then a queue sized so a flood cannot keep the owner
# out (security SEND BACK: per_key=10/per_source=5 let 2 addresses fill the
# whole queue and 503 the owner for as long as they kept refilling):
# - per_source=12 caps one address's in-system requests, so 2 flooding
#   addresses hold at most 24 places and the owner is always admitted behind
#   them, waiting ~24/2 x 0.2 s = ~2.4 s worst case (FIFO: refills queue
#   behind the owner, they cannot jump ahead and sustain the block);
# - per_key/total=60 leaves headroom above any few-address flood, and bounds
#   waiting connections per process;
# - wait=4 s stays inside the web client's 5 s API timeout, so a queued owner
#   login answers instead of aborting client-side; only a flood far beyond a
#   few addresses (or one shared address holding all 12 of its places at the
#   instant the owner arrives) can still 503, and a retry then queues FIFO.
# Same-identifier floods never reach the queue at all (pre-queue limiter checks
# below); rotating unknown emails only ever spend these bounded turns.
LOGIN_QUEUE = FairQueue(running=2, per_key_running=2, per_source=12, per_key=60, total=60, wait=4)
# Failure brakes (15-minute windows), per account only - no per-IP block (see
# module docstring: shared web-server/NAT address = owner-lockout vector).
# Per-email/per-admin sit above the DB lockout (5) so they never lock the owner
# out sooner than the authoritative lockout already would.
EMAIL_FAILURES = FixedWindowLimiter(limit=10, window_seconds=900)
TOTP_FAILURES = FixedWindowLimiter(limit=10, window_seconds=900)


class LoginRequest(BaseModel):
    email: Annotated[str, Field(min_length=3, max_length=254)]
    password: Annotated[str, Field(min_length=1, max_length=MAX_LENGTH)]


class Challenge(BaseModel):
    challenge_token: str
    expires_in: int  # seconds
    next: Literal["totp"] = "totp"


class TotpRequest(BaseModel):
    challenge_token: Annotated[str, Field(min_length=1, max_length=2000)]
    code: Annotated[str, Field(pattern=r"^\d{6}$")]


class PlatformToken(BaseModel):
    access_token: str
    token_type: Literal["bearer"] = "bearer"  # noqa: S105 (OAuth token type, not a secret)
    expires_in: int


class AdminMe(BaseModel):
    id: UUID
    email: str


def _fail(status: int, detail: str, retry_after: int | None = None) -> JSONResponse:
    """An error that still COMMITS the transaction (the failed-attempt counter)."""
    headers = {"Retry-After": str(retry_after)} if retry_after else None
    return JSONResponse(status_code=status, content={"detail": detail}, headers=headers)


async def _count_failure(
    s: AsyncSession, admin_id: UUID, email: str, request: Request, what: str
) -> None:
    """Count a failed attempt and write it (and a lockout) to platform_audit_log. No password
    or code is stored."""
    settings = get_platform_settings()
    locked = (
        await s.execute(
            text(
                "UPDATE super_admins SET"
                " locked_until = CASE WHEN failed_login_count + 1 >= :max"
                "   THEN now() + make_interval(mins => :mins) ELSE locked_until END,"
                " failed_login_count = CASE WHEN failed_login_count + 1 >= :max THEN 0"
                "   ELSE failed_login_count + 1 END WHERE id = :id"
                " RETURNING (locked_until > now()) AS locked"
            ),
            {"max": settings.max_failed_logins, "mins": settings.lockout_minutes, "id": admin_id},
        )
    ).scalar_one()
    db = PlatformDB(session=s, admin_id=admin_id, admin_email=email, ip=client_ip(request))
    await db.audit("admin.login_failed", target=what)
    if locked:
        await db.audit("admin.locked", target=what)


@router.post("/login", operation_id="platformLogin", response_model=Challenge, responses=FAILURES)
async def login(body: LoginRequest, request: Request) -> Challenge | JSONResponse:
    """Step 1: email + password. Returns a 5-minute challenge for the TOTP step."""
    email = body.email.strip().lower()
    # Cheap pre-queue brake: a same-email flood fast-fails generic without
    # occupying queue places (a per-email 429 would confirm the email).
    if not EMAIL_FAILURES.check(email):
        return _fail(401, INVALID)
    async with LOGIN_QUEUE.turn("platform", client_ip(request)):
        return await _login(body, request, email)


async def _login(body: LoginRequest, request: Request, email: str) -> Challenge | JSONResponse:
    async with get_sessionmaker(request)() as session, session.begin():
        row = (
            await session.execute(
                text(
                    "SELECT id, email, password_hash, status,"
                    " coalesce(locked_until > now(), false) AS locked"
                    " FROM super_admins WHERE email = lower(:email)"
                ),
                {"email": email},
            )
        ).first()
        # Same work and same answer for unknown / locked / disabled / wrong password.
        if row is None or row.locked:
            await burn_verify_time(body.password)
            correct = False
        else:
            correct = await verify_password_async(row.password_hash, body.password)
        if row is None or row.locked or not correct or row.status != "active":
            EMAIL_FAILURES.record(email)
            if row is not None and not row.locked and not correct:
                await _count_failure(session, row.id, row.email, request, "password")
            return _fail(401, INVALID)
        token, lifetime = create_challenge_token(row.id)
        return Challenge(challenge_token=token, expires_in=lifetime)


@router.post("/totp", operation_id="platformTotp", response_model=PlatformToken, responses=FAILURES)
async def totp(body: TotpRequest, request: Request) -> PlatformToken | JSONResponse:
    """Step 2: the 6-digit authenticator code. A code works once."""
    # Cheap pre-queue checks: a bad challenge token (no password needed to
    # mint one) or a same-admin code flood must not occupy queue places.
    admin_id = decode_challenge_token(body.challenge_token)
    if admin_id is None or not TOTP_FAILURES.check(str(admin_id)):
        return _fail(401, INVALID)
    async with LOGIN_QUEUE.turn("platform", client_ip(request)):
        return await _totp(body, request, admin_id)


async def _totp(
    body: TotpRequest, request: Request, admin_id: UUID
) -> PlatformToken | JSONResponse:
    async with get_sessionmaker(request)() as session, session.begin():
        row = (
            await session.execute(
                text(
                    "SELECT id, email, totp_secret, last_totp_step, token_version, status,"
                    " coalesce(locked_until > now(), false) AS locked"
                    " FROM super_admins WHERE id = :id FOR UPDATE"
                ),
                {"id": admin_id},
            )
        ).first()
        if row is None or row.status != "active" or row.locked:
            return _fail(401, INVALID)
        secret = totp_crypto.resolve_secret(row.totp_secret)
        if secret is None:
            # Encrypted secret, missing/wrong key: a server configuration problem,
            # not a failed login. Generic answer, no lockout counting, no secret logged.
            logger.error("super admin TOTP secret cannot be decrypted; check TOTP_ENCRYPTION_KEY")
            return _fail(401, INVALID)
        step = matching_step(secret, body.code, row.last_totp_step)
        if step is None:
            TOTP_FAILURES.record(str(admin_id))
            await _count_failure(session, row.id, row.email, request, "totp")
            return _fail(401, INVALID)
        # Opportunistic migration: legacy plaintext (or old-key) secret is re-stored
        # encrypted now that the owner proved possession, when a key is configured.
        migrated: str | None = None
        if totp_crypto.needs_migration(row.totp_secret):
            migrated = totp_crypto.encrypt_secret(secret)
        await session.execute(
            text(
                "UPDATE super_admins SET last_totp_step = :step, failed_login_count = 0,"
                " locked_until = NULL, last_login_at = now(),"
                " totp_confirmed_at = coalesce(totp_confirmed_at, now()),"
                " totp_secret = coalesce(:migrated, totp_secret),"
                " totp_secret_encrypted = coalesce(:migrated_enc, totp_secret_encrypted)"
                " WHERE id = :id"
            ),
            {
                "step": step,
                "id": row.id,
                "migrated": migrated,
                "migrated_enc": True if migrated is not None else None,
            },
        )
        EMAIL_FAILURES.reset(row.email)
        TOTP_FAILURES.reset(str(admin_id))
        ip = client_ip(request)
        await set_platform_context(session, row.id, None, ip)
        await PlatformDB(session=session, admin_id=row.id, admin_email=row.email, ip=ip).audit(
            "admin.login"
        )
        access, lifetime = create_access_token(row.id, row.token_version)
        return PlatformToken(access_token=access, expires_in=lifetime)


@router.get("/me", operation_id="platformMe", responses={401: FAILURES[401]})
async def me(db: CurrentPlatformDB) -> AdminMe:
    return AdminMe(id=db.admin_id, email=db.admin_email)


@router.post("/logout", status_code=204, operation_id="platformLogout")
async def logout(db: CurrentPlatformDB) -> None:
    """Ends every session of this super admin (bumps the token version)."""
    await db.session.execute(
        text("UPDATE super_admins SET token_version = token_version + 1 WHERE id = :id"),
        {"id": db.admin_id},
    )
    await db.audit("admin.logout")
