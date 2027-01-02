"""Per-school login, tokens, password change and reset (RULES R2.1, R2.4).

Everything runs on the school resolved from the host; usernames, tokens and lockouts are
per school. Login takes a username, or the account's email or phone when that value
names exactly one account in the school. Error messages never tell whether an
identifier exists, is shared, or is locked.

Login, change-password and reset-password wait in PASSWORD_QUEUE with no database connection,
and never hold one while argon2 runs: they read in one short transaction, hash, then write in a
second one that locks the user and checks that nothing changed in between.
"""

import asyncio
import hashlib
import hmac
import logging
import secrets
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import Row, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.gate import FairQueue
from app.core.identity import login_phone_key
from app.core.mailer import DEFAULT_PRIMARY_COLOR, Mailer, OtpEmail, get_mailer, is_single_email
from app.core.passwords import (
    MAX_LENGTH,
    burn_verify_time,
    hash_password_async,
    needs_rehash,
    password_problem,
    verify_password_async,
)
from app.core.permissions import ADMIN_KEY, permission_module
from app.core.push import drop_phone, drop_user_phones
from app.core.ratelimit import FixedWindowLimiter
from app.core.rbac import load_access
from app.core.schemas import TENANT_ERRORS, UNAUTHORIZED, ApiError
from app.core.tenancy import (
    ANONYMOUS_ACTOR,
    Auth,
    PasswordChangeTenantDB,
    PublicTenantDB,
    TenantDB,
    act_as,
    client_ip,
    password_change_user,
    public_without_db,
    request_host,
    tenant_transaction,
    unauthorized,
)
from app.core.tokens import create_access_token, hash_opaque_token, new_opaque_token
from app.core.users import revoke_refresh_tokens

router = APIRouter(prefix="/api/v1/auth", tags=["auth"], responses=TENANT_ERRORS)

# The same words for a wrong password, an unknown or shared identifier and a
# locked account: nothing tells which of those it was.
INVALID_LOGIN = "incorrect username, email, phone or password, or too many tries"
# Only after the right password: a wrong one gets INVALID_LOGIN like everyone's.
EXPIRED_PASSWORD = "this temporary password has expired: ask the school office for a new one"  # noqa: S105 (a message)
PASSWORD_QUEUE = FairQueue()
BUSY_RESPONSE: dict[int | str, dict[str, object]] = {
    503: {"model": ApiError, "description": "Too many sign-ins at once (see Retry-After)"}
}
INVALID_REFRESH = "invalid or expired refresh token"
INVALID_RESET = "invalid or expired reset link"
INVALID_OTP = "invalid or expired code"
FORGOT_ACCEPTED = "if the account exists, a reset code has been sent to its email"
OTP_MAX_ATTEMPTS = 5  # wrong tries before the code is invalidated (DB check agrees)

logger = logging.getLogger("app.auth")

# Forgot-password brakes (per process; see core/ratelimit.py). The response is the
# same generic 202 whether limited or not - limits only stop the code + mail, so
# they leak nothing about whether the account exists. Per-identifier is the main
# control (code spam against one account); per-IP is sized for a shared
# address (school NAT, or the web server until it forwards x-internal-client-ip);
# per-school bounds code-table growth and mail volume from a distributed flood.
FORGOT_PER_IDENTIFIER = FixedWindowLimiter(limit=5, window_seconds=3600)
FORGOT_PER_IP = FixedWindowLimiter(limit=30, window_seconds=3600)
FORGOT_PER_SCHOOL = FixedWindowLimiter(limit=200, window_seconds=3600)
# Code guessing: failures only, per identifier+IP. The per-code attempt cap is
# the authoritative control; this bounds guessing across re-issued codes.
OTP_RESET_PER_IDENTIFIER_IP = FixedWindowLimiter(limit=10, window_seconds=900)

Password = Annotated[str, Field(min_length=1, max_length=MAX_LENGTH)]
# Login/forgot/reset accept a username, email or (login only) phone in the
# same field; an email can be longer than a username, so the field caps at
# the email maximum.
Identifier = Annotated[str, Field(min_length=1, max_length=254)]
# [0-9], not \d: Python's \d also matches non-ASCII digits, which would burn
# an attempt instead of answering 422 for a malformed code.
OtpCode = Annotated[str, Field(pattern=r"^[0-9]{6}$")]
OpaqueToken = Annotated[str, Field(min_length=1, max_length=200)]


class LoginRequest(BaseModel):
    # A username, or the account's email or phone (the field name stays for
    # compatibility with existing clients).
    username: Identifier
    password: Password
    # This phone's push endpoint, if the browser has one: alerts to another login stop.
    # No constraints: a validation error would echo the value.
    push_endpoint: str | None = None


class TokenPair(BaseModel):
    access_token: str
    token_type: Literal["bearer"] = "bearer"  # noqa: S105 (OAuth token type, not a secret)
    expires_in: int  # seconds
    refresh_token: str
    refresh_expires_in: int  # seconds
    must_change_password: bool


class RefreshRequest(BaseModel):
    refresh_token: OpaqueToken


class LogoutRequest(BaseModel):
    refresh_token: OpaqueToken | None = None
    push_endpoint: str | None = None  # this phone stops getting alerts


class MeRole(BaseModel):
    role_id: UUID
    key: str
    name: str
    branch_id: UUID | None  # None = all branches


class Me(BaseModel):
    id: UUID
    username: str
    must_change_password: bool
    roles: list[MeRole]
    permissions: list[str]  # union over roles, module permissions only for enabled modules
    allowed_branch_ids: list[UUID] | None  # None = all branches


class ChangePasswordRequest(BaseModel):
    current_password: Password
    new_password: Password


class ForgotPasswordRequest(BaseModel):
    # A username or the account's email (the field name stays for compatibility).
    username: Identifier


class ResetPasswordOtpRequest(BaseModel):
    # The same username or email given to forgot-password, plus the emailed code.
    username: Identifier
    code: OtpCode
    new_password: Password


class ResetPasswordRequest(BaseModel):
    token: OpaqueToken
    new_password: Password


class Message(BaseModel):
    detail: str


def _error(status: int, detail: str) -> JSONResponse:
    """An error response that still COMMITS the request transaction (failed-login counters,
    token revocation). Raising HTTPException would roll those writes back."""
    return JSONResponse(status_code=status, content={"detail": detail})


async def _issue_tokens(
    s: AsyncSession, tenant_id: UUID, user_id: UUID, version: int, must_change: bool
) -> TokenPair:
    settings = get_settings()
    refresh, refresh_hash = new_opaque_token()
    refresh_lifetime = settings.refresh_token_days * 86400
    await s.execute(
        text(
            "INSERT INTO refresh_tokens (user_id, token_hash, expires_at)"
            " VALUES (:uid, :hash, now() + make_interval(secs => :secs))"
        ),
        {"uid": user_id, "hash": refresh_hash, "secs": float(refresh_lifetime)},
    )
    access, lifetime = create_access_token(user_id, tenant_id, version)
    return TokenPair(
        access_token=access,
        expires_in=lifetime,
        refresh_token=refresh,
        refresh_expires_in=refresh_lifetime,
        must_change_password=must_change,
    )


async def _set_password(s: AsyncSession, user_id: UUID, password_hash: str) -> int:
    """New hash, clears must-change and lockout, bumps the token version (old access tokens
    die), revokes every refresh token. Returns the new token version."""
    version: int = (
        await s.execute(
            text(
                "UPDATE users SET password_hash = :hash, must_change_password = false,"
                " failed_login_count = 0, locked_until = NULL, temp_password_expires_at = NULL,"
                " token_version = token_version + 1 WHERE id = :uid RETURNING token_version"
            ),
            {"hash": password_hash, "uid": user_id},
        )
    ).scalar_one()
    await revoke_refresh_tokens(s, user_id)
    return version


async def _locked_user(s: AsyncSession, user_id: UUID) -> Row[Any] | None:
    """The user as it is now, locked until commit (an office reset waits, or we see it)."""
    return (
        await s.execute(
            text(
                "SELECT password_hash, status, must_change_password, token_version,"
                " coalesce(locked_until > now(), false) AS locked,"
                " coalesce(temp_password_expires_at <= now(), false) AS expired"
                " FROM users WHERE id = :uid FOR UPDATE"
            ),
            {"uid": user_id},
        )
    ).first()


@router.post(
    "/login",
    operation_id="login",
    response_model=TokenPair,
    responses={
        401: {"model": ApiError, "description": INVALID_LOGIN},
        403: {"model": ApiError, "description": "Temporary password expired, or school suspended"},
        **BUSY_RESPONSE,
    },
    dependencies=[Depends(public_without_db)],
)
async def login(body: LoginRequest, request: Request) -> TokenPair | JSONResponse:
    async with PASSWORD_QUEUE.turn(request_host(request), client_ip(request)):
        return await _login(body, request)


# Resolve a login identifier inside this school only (RLS): username first,
# else email, else phone. Email/phone are read from the login row and, when
# the school holds the contact on the person instead, the linked staff /
# guardian record - the same sources forgot-password mails (students have no
# contact columns, so a student logs in by username or the email/phone set on
# their login). A username match wins over another account's email/phone
# (usernames may contain @ or look like a number). An email/phone naming two
# or more accounts - a shared family inbox/number, a teacher who is also a
# parent, even if one of them is disabled - is ambiguous and resolves to
# nobody: it can never open, or count lockout tries against, the wrong
# account, and those users log in by username. The identifier itself is
# never logged or stored; only the resolved user is audited, as before.
# One UNION ALL branch per source on the generated *_key columns (0074), so
# every branch is a (tenant_id, key) index lookup even on a generic plan;
# nullif(..., '') turns a non-email/non-phone identifier into a NULL key
# that matches nobody, instead of matching every blank contact.
_RESOLVE_LOGIN = text(
    "WITH matched AS ("
    " SELECT tenant_id, id, bool_or(username_match) AS username_match FROM ("
    "  SELECT tenant_id, id, true AS username_match FROM users"
    "   WHERE username_key = lower(:ident)"
    "  UNION ALL SELECT tenant_id, id, false FROM users"
    "   WHERE email_key = nullif(:email, '')"
    "  UNION ALL SELECT tenant_id, user_id, false FROM staff"
    "   WHERE user_id IS NOT NULL AND email_key = nullif(:email, '')"
    "  UNION ALL SELECT tenant_id, user_id, false FROM guardians"
    "   WHERE user_id IS NOT NULL AND email_key = nullif(:email, '')"
    "  UNION ALL SELECT tenant_id, id, false FROM users"
    "   WHERE phone_key = nullif(:phone, '')"
    "  UNION ALL SELECT tenant_id, user_id, false FROM staff"
    "   WHERE user_id IS NOT NULL AND phone_key = nullif(:phone, '')"
    "  UNION ALL SELECT tenant_id, user_id, false FROM guardians"
    "   WHERE user_id IS NOT NULL AND phone_key = nullif(:phone, '')"
    " ) hits GROUP BY tenant_id, id)"
    " SELECT u.id, u.password_hash, u.status,"
    " coalesce(u.locked_until > now(), false) AS locked, m.username_match"
    " FROM matched m JOIN users u ON u.tenant_id = m.tenant_id AND u.id = m.id"
    " ORDER BY m.username_match DESC, u.id"
    " LIMIT 3"
)


async def _resolve_login(s: AsyncSession, identifier: str) -> Row[Any] | None:
    rows = (
        await s.execute(
            _RESOLVE_LOGIN,
            {
                "ident": identifier,
                # Only a bare address is an email identifier, and only a bare
                # Pakistani number is a phone one; anything else can match a
                # username alone, never a stored free-text contact value.
                "email": identifier.lower() if is_single_email(identifier) else "",
                "phone": login_phone_key(identifier),
            },
        )
    ).all()
    if rows and (rows[0].username_match or len(rows) == 1):
        return rows[0]
    return None  # unknown, or a shared email/phone: the same generic failure


async def _login(body: LoginRequest, request: Request) -> TokenPair | JSONResponse:
    async with tenant_transaction(request, Auth.PUBLIC) as db:
        user = await _resolve_login(db.session, body.username.strip())
    # Every failure does the same work (one verify, a second transaction, the same statements),
    # so timing doesn't tell whether the identifier exists or is shared. No connection while
    # argon2 runs.
    open_to_try = user is not None and user.status == "active" and not user.locked
    if user is None:
        await burn_verify_time(body.password)
        correct = False
    else:
        correct = await verify_password_async(user.password_hash, body.password)
    new_hash = (
        await hash_password_async(body.password)
        if user is not None and correct and open_to_try and needs_rehash(user.password_hash)
        else None
    )
    async with tenant_transaction(request, Auth.PUBLIC) as db:
        s = db.session
        settings = get_settings()
        # Parallel tries for one user take turns here, so failed attempts count exactly and a
        # guess arriving after the lock is refused even when it is right.
        now = await _locked_user(s, user.id if user else ANONYMOUS_ACTOR)  # nil id: no row
        counts = (
            user is not None
            and now is not None
            and now.status == "active"
            and not now.locked
            and now.password_hash == user.password_hash  # not changed while we were checking
        )
        if user is None or now is None or not (correct and counts):
            # a transaction id for every failure: each commit waits for the disk alike
            await s.execute(text("SELECT pg_current_xact_id()"))
            await act_as(s, ANONYMOUS_ACTOR)
            await s.execute(
                text(
                    "UPDATE users SET"
                    " failed_login_count = CASE WHEN failed_login_count + 1 >= :max THEN 0"
                    "   ELSE failed_login_count + 1 END,"
                    " locked_until = CASE WHEN failed_login_count + 1 >= :max"
                    "   THEN now() + make_interval(mins => :mins) ELSE locked_until END"
                    " WHERE id = :uid"
                ),
                {
                    "max": settings.max_failed_logins,
                    "mins": settings.lockout_minutes,
                    # nothing to count (unknown, locked, disabled): the nil id matches no row,
                    # so no write and no audit row, however many names are tried
                    "uid": user.id if user and counts else ANONYMOUS_ACTOR,
                },
            )
            return _error(401, INVALID_LOGIN)
        if now.expired:
            return _error(403, EXPIRED_PASSWORD)

        await act_as(s, user.id)
        await s.execute(
            text(
                "UPDATE users SET failed_login_count = 0, locked_until = NULL,"
                " last_login_at = now(), password_hash = coalesce(:new_hash, password_hash)"
                " WHERE id = :uid"
            ),
            {"uid": user.id, "new_hash": new_hash},
        )
        if body.push_endpoint:
            await drop_phone(s, body.push_endpoint, keep_user=user.id)
        return await _issue_tokens(
            s, db.tenant_id, user.id, now.token_version, now.must_change_password
        )


@router.post(
    "/refresh",
    operation_id="refreshTokens",
    response_model=TokenPair,
    responses={401: {"model": ApiError, "description": INVALID_REFRESH}},
)
async def refresh(body: RefreshRequest, db: PublicTenantDB) -> TokenPair | JSONResponse:
    """Rotate: the presented refresh token is revoked and a new pair is issued. Presenting
    an already-revoked token (theft or replay) revokes all of that user's sessions — except
    a token replaced by rotation moments ago: parallel browser requests (polling, prefetch,
    a second tab, another web instance) race the rotation with the same old token, and that
    must not sign the user out mid-use. Logout/reset/disable revocations get no grace."""
    s = db.session
    token = {
        "hash": hash_opaque_token(body.refresh_token),
        "grace": float(get_settings().refresh_reuse_grace_seconds),
    }
    owner = (
        await s.execute(text("SELECT user_id FROM refresh_tokens WHERE token_hash = :hash"), token)
    ).scalar_one_or_none()
    if owner is not None:
        # The user first, then the token: the order a reset or disable takes them, so the two
        # can't deadlock. The token is read after, as they left it.
        await s.execute(text("SELECT 1 FROM users WHERE id = :id FOR KEY SHARE"), {"id": owner})
    row = (
        await s.execute(
            text(
                "SELECT r.id, r.user_id, r.revoked_at IS NOT NULL AS revoked,"
                " coalesce(r.replaced_at > now() - make_interval(secs => :grace), false)"
                "   AS in_grace,"
                " r.expires_at <= now()"
                "   OR coalesce(u.temp_password_expires_at <= now(), false) AS expired,"
                " u.status, u.token_version,"
                " u.must_change_password"
                " FROM refresh_tokens r JOIN users u ON u.id = r.user_id"
                " WHERE r.token_hash = :hash"
                # A concurrent refresh with the same token waits here, then sees it revoked.
                " FOR UPDATE OF r"
            ),
            token,
        )
    ).first()
    if row is None:
        return _error(401, INVALID_REFRESH)
    await act_as(s, row.user_id)
    if row.revoked and not row.in_grace:
        await revoke_refresh_tokens(s, row.user_id)
        await drop_user_phones(s, row.user_id)  # a stolen session may have turned one on
        return _error(401, INVALID_REFRESH)
    if row.expired or row.status != "active":
        return _error(401, INVALID_REFRESH)
    if not row.revoked:
        # Rotation revocation, marked so a racing replay inside the grace
        # window is recognised above. A grace replay leaves replaced_at as
        # it is: the window is fixed from the rotation, never sliding.
        await s.execute(
            text(
                "UPDATE refresh_tokens SET revoked_at = now(), replaced_at = now() WHERE id = :id"
            ),
            {"id": row.id},
        )
    return await _issue_tokens(
        s, db.tenant_id, row.user_id, row.token_version, row.must_change_password
    )


@router.post("/logout", operation_id="logout", status_code=204, responses=UNAUTHORIZED)
async def logout(db: PasswordChangeTenantDB, body: LogoutRequest | None = None) -> Response:
    """Revokes the given refresh token (if it is this user's) and stops alerts to the given
    phone. The access token simply expires (at most access_token_minutes)."""
    if body and body.push_endpoint:
        await drop_phone(db.session, body.push_endpoint)
    if body and body.refresh_token:
        # Revoke the presented token and end the rotation grace window on the
        # user's other tokens, so a just-replaced predecessor cannot
        # resurrect this session inside the grace seconds.
        await db.session.execute(
            text(
                "UPDATE refresh_tokens"
                " SET revoked_at = CASE WHEN token_hash = :hash"
                "   THEN coalesce(revoked_at, now()) ELSE revoked_at END,"
                " replaced_at = NULL"
                " WHERE user_id = :uid"
                "   AND ((token_hash = :hash AND revoked_at IS NULL)"
                "        OR replaced_at IS NOT NULL)"
            ),
            {"hash": hash_opaque_token(body.refresh_token), "uid": db.user_id},
        )
    return Response(status_code=204)


@router.get("/me", operation_id="getMe", responses=UNAUTHORIZED)
async def me(db: PasswordChangeTenantDB) -> Me:
    row = (
        await db.session.execute(
            text("SELECT id, username, must_change_password FROM users WHERE id = :uid"),
            {"uid": db.user_id},
        )
    ).one()
    access = await load_access(db.session, row.id)
    enabled = set(
        (
            await db.session.execute(text("SELECT module_key FROM tenant_modules WHERE enabled"))
        ).scalars()
    )
    permissions = sorted(
        p
        for p in access.all_permissions()
        if (permission_module(p) or "") in enabled or permission_module(p) is None
    )
    scope = access.allowed_branch_ids()
    return Me(
        **row._asdict(),
        roles=[
            MeRole(role_id=g.role_id, key=g.role_key, name=g.role_name, branch_id=g.branch_id)
            for g in access.grants
        ],
        permissions=permissions,
        allowed_branch_ids=None if scope is None else sorted(scope),
    )


def _current_user_id(db: TenantDB) -> UUID:
    if db.user_id is None:  # unreachable: PasswordChangeTenantDB always authenticates
        raise HTTPException(status_code=401, detail="not authenticated")
    return db.user_id


@router.post(
    "/change-password",
    operation_id="changePassword",
    response_model=TokenPair,
    responses={
        **UNAUTHORIZED,
        **BUSY_RESPONSE,
        400: {"model": ApiError, "description": "Wrong current or weak new password"},
    },
    dependencies=[Depends(password_change_user)],
)
async def change_password(
    body: ChangePasswordRequest, request: Request
) -> TokenPair | JSONResponse:
    """Needs the current password. Returns a fresh token pair: all earlier access and
    refresh tokens of this user stop working."""
    async with PASSWORD_QUEUE.turn(request_host(request), client_ip(request)):
        return await _change_password(body, request)


async def _change_password(
    body: ChangePasswordRequest, request: Request
) -> TokenPair | JSONResponse:
    async with tenant_transaction(request, Auth.USER_MUST_CHANGE_OK) as db:
        uid = _current_user_id(db)
        user = (
            await db.session.execute(
                text("SELECT username, password_hash, token_version FROM users WHERE id = :uid"),
                {"uid": uid},
            )
        ).one()
    if not await verify_password_async(user.password_hash, body.current_password):
        return _error(400, "current password is incorrect")
    if body.new_password == body.current_password:
        return _error(400, "new password must be different")
    problem = password_problem(body.new_password, user.username)
    if problem:
        return _error(400, problem)
    new_hash = await hash_password_async(body.new_password)
    async with tenant_transaction(request, Auth.USER_MUST_CHANGE_OK) as db:
        now = await _locked_user(db.session, uid)
        # An office reset or disable that got in between wins: this session is over.
        if (
            now is None
            or now.status != "active"
            or now.token_version != user.token_version
            or now.password_hash != user.password_hash
        ):
            raise unauthorized()
        version = await _set_password(db.session, uid, new_hash)
        return await _issue_tokens(db.session, db.tenant_id, uid, version, must_change=False)


def _otp_hash(tenant_id: UUID, user_id: UUID, code: str) -> str:
    """HMAC-SHA256 of the code, keyed with the JWT secret: a database leak alone
    cannot brute-force the 1,000,000 codes offline, and a code minted for one
    school/user never verifies for another."""
    key = get_settings().jwt_secret.get_secret_value().encode()
    return hmac.new(key, f"{tenant_id}:{user_id}:{code}".encode(), hashlib.sha256).hexdigest()


# Resolve a username OR email to the active account, inside this school only
# (RLS). The destination email coalesces users -> staff -> guardians, so a
# teacher/parent whose login has no email still gets the code at the address
# the school holds for them. A username match wins over an email match (one
# person's username could be another's email). An email shared by two active
# accounts (family inbox, teacher+parent) is ambiguous: it resolves to
# nobody, so a code can never reset the wrong account - those users reset by
# username, and the code still lands in the shared inbox. School name/colour
# brand the tenant template; the system admin role gets the platform one.
_RESOLVE_IDENTIFIER = text(
    "SELECT u.id, u.username, lower(u.username) = lower(:ident) AS username_match,"
    " coalesce(nullif(btrim(u.email), ''),"
    "   (SELECT nullif(btrim(email), '') FROM staff"
    "     WHERE user_id = u.id AND nullif(btrim(email), '') IS NOT NULL"
    "     ORDER BY id LIMIT 1),"
    "   (SELECT nullif(btrim(email), '') FROM guardians"
    "     WHERE user_id = u.id AND nullif(btrim(email), '') IS NOT NULL"
    "     ORDER BY id LIMIT 1)) AS email,"
    " EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id"
    "   WHERE ur.user_id = u.id AND r.is_system AND r.key = :admin) AS is_admin,"
    " (SELECT name FROM tenants) AS school_name,"
    " (SELECT primary_color FROM tenant_branding) AS primary_color"
    " FROM users u"
    " WHERE u.status = 'active'"
    "   AND (lower(u.username) = lower(:ident)"
    "     OR lower(coalesce(u.email, '')) = lower(:ident)"
    "     OR EXISTS (SELECT 1 FROM staff WHERE user_id = u.id"
    "                  AND lower(coalesce(email, '')) = lower(:ident))"
    "     OR EXISTS (SELECT 1 FROM guardians WHERE user_id = u.id"
    "                  AND lower(coalesce(email, '')) = lower(:ident)))"
    " ORDER BY (lower(u.username) = lower(:ident)) DESC, u.id"
    " LIMIT 2"
)


async def _resolve_identifier(s: AsyncSession, identifier: str) -> Row[Any] | None:
    if not identifier:
        return None
    rows = (await s.execute(_RESOLVE_IDENTIFIER, {"ident": identifier, "admin": ADMIN_KEY})).all()
    if not rows:
        return None
    if len(rows) > 1 and not rows[0].username_match:
        return None  # shared email, no username match: ambiguous, reset by username
    return rows[0]


@router.post(
    "/forgot-password",
    operation_id="forgotPassword",
    status_code=202,
    dependencies=[Depends(public_without_db)],
)
async def forgot_password(
    body: ForgotPasswordRequest,
    request: Request,
    mailer: Annotated[Mailer, Depends(get_mailer)],
) -> Message:
    """Email a one-time reset code. Always 202 with the same message, whether
    or not the account exists, has an email, or the request is rate limited.
    The mail is sent after the code commits, with no database connection held;
    a send failure is logged and still answers 202 (the code stays valid, the
    user can ask again)."""
    host = request_host(request)
    identifier = body.username.strip()
    keys = (
        (FORGOT_PER_IDENTIFIER, f"{host}|{identifier.lower()}"),
        (FORGOT_PER_IP, f"{host}|{client_ip(request)}"),
        (FORGOT_PER_SCHOOL, host),
    )
    if not all(limiter.check(key) for limiter, key in keys):
        return Message(detail=FORGOT_ACCEPTED)  # limited: no code, no mail, same answer
    for limiter, key in keys:
        limiter.record(key)
    settings = get_settings()
    email: OtpEmail | None = None
    async with tenant_transaction(request, Auth.PUBLIC) as db:
        s = db.session
        row = await _resolve_identifier(s, identifier)
        # A stored "email" that is not one bare address (free-text forms) gets
        # no code at all: a comma form would mail a second recipient.
        if row is not None and row.email and is_single_email(row.email):
            code = f"{secrets.randbelow(1_000_000):06d}"
            await act_as(s, ANONYMOUS_ACTOR)
            # Only the newest code works: earlier unused codes die now.
            await s.execute(
                text(
                    "UPDATE password_reset_otps SET used_at = now()"
                    " WHERE user_id = :uid AND used_at IS NULL"
                ),
                {"uid": row.id},
            )
            await s.execute(
                text(
                    "INSERT INTO password_reset_otps (user_id, code_hash, expires_at)"
                    " VALUES (:uid, :hash, now() + make_interval(mins => :mins))"
                ),
                {
                    "uid": row.id,
                    "hash": _otp_hash(db.tenant_id, row.id, code),
                    "mins": settings.password_otp_minutes,
                },
            )
            email = OtpEmail(
                to=row.email,
                username=row.username,
                code=code,
                expires_minutes=settings.password_otp_minutes,
                brand_name=(
                    settings.platform_name
                    if row.is_admin
                    else (row.school_name or settings.platform_name)
                ),
                primary_color=row.primary_color or DEFAULT_PRIMARY_COLOR,
                platform=bool(row.is_admin),
            )
    if email is not None:
        try:
            await asyncio.to_thread(mailer.send_password_otp, email)
        except Exception as exc:  # noqa: BLE001 - a mail failure must not leak or 500 the 202
            # Safe category only: SMTP errors can carry addresses/server text/secrets.
            reason = "invalid email format" if isinstance(exc, ValueError) else type(exc).__name__
            logger.warning("password reset code email failed to send (%s)", reason)
    return Message(detail=FORGOT_ACCEPTED)


@router.post(
    "/reset-password",
    operation_id="resetPassword",
    response_model=Message,
    responses={
        400: {"model": ApiError, "description": "Invalid/expired link or weak password"},
        **BUSY_RESPONSE,
    },
    dependencies=[Depends(public_without_db)],
)
async def reset_password(body: ResetPasswordRequest, request: Request) -> Message | JSONResponse:
    """Single use; on success every reset link and session of the user is invalidated."""
    async with PASSWORD_QUEUE.turn(request_host(request), client_ip(request)):
        return await _reset_password(body, request)


_RESET_LINK = text(
    "SELECT t.user_id, u.username FROM password_reset_tokens t JOIN users u ON u.id = t.user_id"
    " WHERE t.token_hash = :hash AND t.used_at IS NULL AND t.expires_at > now()"
    " AND u.status = 'active'"
)


async def _reset_password(body: ResetPasswordRequest, request: Request) -> Message | JSONResponse:
    link = {"hash": hash_opaque_token(body.token)}
    async with tenant_transaction(request, Auth.PUBLIC) as db:
        row = (await db.session.execute(_RESET_LINK, link)).first()
    if row is None:
        return _error(400, INVALID_RESET)
    problem = password_problem(body.new_password, row.username)
    if problem:
        return _error(400, problem)  # the link stays usable for a better password
    new_hash = await hash_password_async(body.new_password)
    async with tenant_transaction(request, Auth.PUBLIC) as db:
        s = db.session
        await _locked_user(s, row.user_id)
        if (await s.execute(_RESET_LINK, link)).first() is None:  # used or disabled meanwhile
            return _error(400, INVALID_RESET)
        await act_as(s, row.user_id)
        await s.execute(
            text(
                "UPDATE password_reset_tokens SET used_at = now()"
                " WHERE user_id = :uid AND used_at IS NULL"
            ),
            {"uid": row.user_id},
        )
        await s.execute(
            text(
                "UPDATE password_reset_otps SET used_at = now()"
                " WHERE user_id = :uid AND used_at IS NULL"
            ),
            {"uid": row.user_id},
        )
        await _set_password(s, row.user_id, new_hash)
    return Message(detail="password updated")


@router.post(
    "/reset-password-otp",
    operation_id="resetPasswordOtp",
    response_model=Message,
    responses={
        400: {"model": ApiError, "description": "Invalid/expired code or weak password"},
        **BUSY_RESPONSE,
    },
    dependencies=[Depends(public_without_db)],
)
async def reset_password_otp(
    body: ResetPasswordOtpRequest, request: Request
) -> Message | JSONResponse:
    """Single use; on success every code, reset link and session of the user is
    invalidated. Wrong, expired, used and unknown-account all answer the same
    generic 400, so nothing here tells whether the account exists."""
    async with PASSWORD_QUEUE.turn(request_host(request), client_ip(request)):
        return await _reset_password_otp(body, request)


async def _reset_password_otp(
    body: ResetPasswordOtpRequest, request: Request
) -> Message | JSONResponse:
    host = request_host(request)
    identifier = body.username.strip()
    limit_key = f"{host}|{identifier.lower()}|{client_ip(request)}"
    if not OTP_RESET_PER_IDENTIFIER_IP.check(limit_key):
        return _error(400, INVALID_OTP)  # limited: same answer as a wrong code

    def fail() -> JSONResponse:
        OTP_RESET_PER_IDENTIFIER_IP.record(limit_key)
        return _error(400, INVALID_OTP)

    async with tenant_transaction(request, Auth.PUBLIC) as db:
        s = db.session
        user = await _resolve_identifier(s, identifier)
        if user is None:
            return fail()
        # The newest unused code, locked so parallel guesses count exactly.
        otp = (
            await s.execute(
                text(
                    "SELECT id, code_hash, attempts, expires_at <= now() AS expired"
                    " FROM password_reset_otps"
                    " WHERE user_id = :uid AND used_at IS NULL"
                    " ORDER BY created_at DESC LIMIT 1 FOR UPDATE"
                ),
                {"uid": user.id},
            )
        ).first()
        if otp is None:
            return fail()
        await act_as(s, ANONYMOUS_ACTOR)
        if otp.expired or otp.attempts >= OTP_MAX_ATTEMPTS:
            await s.execute(
                text("UPDATE password_reset_otps SET used_at = now() WHERE id = :id"),
                {"id": otp.id},
            )
            return fail()
        expected = _otp_hash(db.tenant_id, user.id, body.code)
        if not hmac.compare_digest(expected, otp.code_hash):
            # Count the miss; the cap-th miss kills the code.
            await s.execute(
                text(
                    "UPDATE password_reset_otps"
                    " SET attempts = attempts + 1,"
                    "     used_at = CASE WHEN attempts + 1 >= :cap THEN now() ELSE used_at END"
                    " WHERE id = :id"
                ),
                {"id": otp.id, "cap": OTP_MAX_ATTEMPTS},
            )
            return fail()
        otp_id, username, user_id = otp.id, user.username, user.id
    # The code is right (the caller proved the mailbox). A weak password is
    # refused WITHOUT consuming the code, like the link flow.
    problem = password_problem(body.new_password, username)
    if problem:
        return _error(400, problem)
    new_hash = await hash_password_async(body.new_password)  # no connection held
    async with tenant_transaction(request, Auth.PUBLIC) as db:
        s = db.session
        now = await _locked_user(s, user_id)
        otp = (
            await s.execute(
                text(
                    "SELECT code_hash FROM password_reset_otps"
                    " WHERE id = :id AND used_at IS NULL AND expires_at > now()"
                    "   AND attempts < :cap FOR UPDATE"
                ),
                {"id": otp_id, "cap": OTP_MAX_ATTEMPTS},
            )
        ).first()
        # Used, expired, capped or disabled while we were hashing: generic 400.
        if (
            now is None
            or now.status != "active"
            or otp is None
            or not hmac.compare_digest(_otp_hash(db.tenant_id, user_id, body.code), otp.code_hash)
        ):
            return fail()
        await act_as(s, user_id)  # audit actor = the user resetting their password
        await s.execute(
            text(
                "UPDATE password_reset_otps SET used_at = now()"
                " WHERE user_id = :uid AND used_at IS NULL"
            ),
            {"uid": user_id},
        )
        await s.execute(
            text(
                "UPDATE password_reset_tokens SET used_at = now()"
                " WHERE user_id = :uid AND used_at IS NULL"
            ),
            {"uid": user_id},
        )
        await _set_password(s, user_id, new_hash)  # revokes every session
    return Message(detail="password updated")
