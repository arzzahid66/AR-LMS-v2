"""Super admin bootstrap CLI (there is no signup endpoint). Runs as the owner role.

    FSS_SUPERADMIN_PASSWORD=... python -m scripts.platform_admin create someone@example.com
    FSS_SUPERADMIN_PASSWORD=... python -m scripts.platform_admin reset someone@example.com
    python -m scripts.platform_admin totp someone@example.com     # dev only (APP_ENV=local)

`create` stores an argon2 password hash and a fresh TOTP secret and prints the secret and the
otpauth:// URI ONCE (scan it into an authenticator app). 2FA is mandatory on every login.
`reset` does the same for an existing admin (old password, TOTP secret and sessions die).
When a valid TOTP_ENCRYPTION_KEY (the CURRENT key) is set in this shell the stored secret
is AES-256-GCM encrypted (app/platform/totp_crypto.py); without one - unset, malformed, or
only TOTP_ENCRYPTION_KEY_OLD set (that key is decrypt-only, for rotation) - the secret is
stored plaintext as before and a warning is printed. Set the current key on the API and it
encrypts on the next successful login.
"""

import asyncio
import os
import sys

from argon2 import PasswordHasher
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine, create_async_engine

from app.core.passwords import password_problem
from app.platform import totp_crypto
from app.platform.security import current_step, new_totp_secret, otpauth_uri, totp_code


async def upsert_super_admin(
    conn: AsyncConnection, email: str, password: str, totp_secret: str, *, reset: bool = False
) -> bool:
    """Insert a super admin; returns False when the email already exists (unless reset)."""
    email = email.strip().lower()
    hashed = PasswordHasher().hash(password)
    stored, encrypted = totp_crypto.store_form(totp_secret)
    params = {"e": email, "h": hashed, "t": stored, "enc": encrypted}
    if reset:
        result = await conn.execute(
            text(
                "INSERT INTO super_admins (email, password_hash, totp_secret,"
                " totp_secret_encrypted) VALUES (:e, :h, :t, :enc)"
                " ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash,"
                " totp_secret = EXCLUDED.totp_secret,"
                " totp_secret_encrypted = EXCLUDED.totp_secret_encrypted,"
                " totp_confirmed_at = NULL, last_totp_step = NULL, failed_login_count = 0,"
                " locked_until = NULL, token_version = super_admins.token_version + 1"
            ),
            params,
        )
    else:
        result = await conn.execute(
            text(
                "INSERT INTO super_admins (email, password_hash, totp_secret,"
                " totp_secret_encrypted) VALUES (:e, :h, :t, :enc) ON CONFLICT DO NOTHING"
            ),
            params,
        )
    return bool(result.rowcount)


def _engine() -> AsyncEngine:
    url = os.environ.get("MIGRATION_DATABASE_URL", "")
    if not url:
        raise SystemExit("MIGRATION_DATABASE_URL is not set (owner role connection)")
    return create_async_engine(url)


async def create(email: str, *, reset: bool = False) -> None:
    password = os.environ.get("FSS_SUPERADMIN_PASSWORD", "")
    problem = password_problem(password, email.split("@")[0])
    if problem:
        raise SystemExit(f"set FSS_SUPERADMIN_PASSWORD: {problem}")
    secret = new_totp_secret()
    engine = _engine()
    try:
        async with engine.begin() as conn:
            created = await upsert_super_admin(conn, email, password, secret, reset=reset)
    finally:
        await engine.dispose()
    if not created:
        raise SystemExit(f"{email} already exists; nothing changed (use reset to replace it)")
    print(f"super admin {'reset' if reset else 'created'}: {email.strip().lower()}")
    if not totp_crypto.encryption_enabled():
        print(
            "WARNING: no valid TOTP_ENCRYPTION_KEY (current key) here; secret stored "
            "plaintext. TOTP_ENCRYPTION_KEY_OLD alone never encrypts (decrypt-only). "
            "Set the current key on the platform API and it encrypts on the next "
            "successful login.",
            file=sys.stderr,
        )
    print(f"TOTP secret (shown once): {secret}")
    print(f"otpauth URI: {otpauth_uri(email.strip().lower(), secret)}")


async def show_code(email: str) -> None:
    if os.environ.get("APP_ENV") != "local":
        raise SystemExit("refusing: printing TOTP codes is for APP_ENV=local only")
    engine = _engine()
    try:
        async with engine.connect() as conn:
            secret = (
                await conn.execute(
                    text("SELECT totp_secret FROM super_admins WHERE email = :e"),
                    {"e": email.strip().lower()},
                )
            ).scalar_one_or_none()
    finally:
        await engine.dispose()
    if secret is None:
        raise SystemExit("no such super admin")
    resolved = totp_crypto.resolve_secret(secret)
    if resolved is None:
        raise SystemExit("stored TOTP secret cannot be decrypted; check TOTP_ENCRYPTION_KEY")
    print(totp_code(resolved, current_step()))


def main() -> None:
    if len(sys.argv) != 3 or sys.argv[1] not in ("create", "reset", "totp"):
        raise SystemExit(__doc__)
    if sys.argv[1] == "totp":
        asyncio.run(show_code(sys.argv[2]))
    else:
        asyncio.run(create(sys.argv[2], reset=sys.argv[1] == "reset"))


if __name__ == "__main__":
    main()
