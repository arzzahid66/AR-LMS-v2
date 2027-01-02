"""Settings from environment variables (the root Makefile exports the API's variables)."""

import os
from functools import lru_cache

from pydantic import AliasChoices, Field, SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

MIN_JWT_SECRET_LENGTH = 32
# A school whose last completed fee check is older than this is never shown as OK (M4).
FEE_CHECK_STALE_HOURS = 48


class Settings(BaseSettings):
    model_config = SettingsConfigDict(extra="ignore")

    # Runtime connection: the non-owner app role (fss_app), via PgBouncer in Docker.
    database_url: SecretStr
    # HS256 signing key for access tokens (JWT_SECRET). Env only; at least 32 characters.
    jwt_secret: SecretStr
    access_token_minutes: int = 15
    refresh_token_days: int = 14
    # A refresh token replaced by rotation may be presented again this long
    # (parallel browser requests on different web instances race the rotation);
    # after it, replay is theft and revokes every session. Logout/reset/disable
    # revocations never get this grace.
    refresh_reuse_grace_seconds: int = 30
    reset_token_minutes: int = 30  # the DB refuses more than 30
    max_failed_logins: int = 5
    lockout_minutes: int = 15
    # Where this process runs. Defaults to the strictest value; local dev sets APP_ENV=local.
    app_env: str = "production"
    # Local development only: the X-Tenant header (a slug) overrides the Host header.
    # Refused unless APP_ENV=local.
    dev_mode: bool = False
    # Deployed web server -> API (deploy slice): the Next.js server forwards the school host
    # in X-Internal-Tenant-Host, trusted only with this shared secret (see core/tenancy.py).
    # Unset = header ignored, school resolved from Host (own-VPS subdomains). >= 32 chars.
    internal_tenant_secret: SecretStr | None = None
    # Where school logos are served from for PDFs (the web app's origin, e.g. http://web:3000).
    # Unset = PDFs carry the school's name and colours without a logo.
    logo_base_url: str | None = None
    # Email for password-reset OTPs (core/mailer.py). Env only, so swapping provider
    # (Gmail, SES, Mailgun, own VPS) is an env change, never a code change. Unset or
    # partial = feature inert: forgot-password still answers 202 and the mailer logs
    # a warning. Required together: SMTP_HOST + SMTP_FROM_EMAIL, and SMTP_USERNAME /
    # SMTP_PASSWORD both or neither (neither = unauthenticated relay).
    # Owner set these in Vercel (ar-lms-api) 2027-01-02; env applies on redeploy.
    smtp_host: str | None = None
    smtp_port: int = 587
    smtp_username: str | None = Field(
        default=None,
        validation_alias=AliasChoices("smtp_username", "SMTP_USERNAME", "smtp_user", "SMTP_USER"),
    )
    smtp_password: SecretStr | None = None
    smtp_from_email: str | None = Field(
        default=None,
        validation_alias=AliasChoices(
            "smtp_from_email", "SMTP_FROM_EMAIL", "smtp_from", "SMTP_FROM"
        ),
    )
    # Optional fixed From display name. Unset (the norm) = the school's name for
    # tenant users, PLATFORM_NAME for the school admin.
    smtp_from_name: str | None = None
    smtp_security: str = "starttls"  # starttls | ssl | none (checked at boot)
    smtp_timeout_seconds: float = 10
    # One-time code lifetime for forgot-password (owner: 5-10 minutes).
    password_otp_minutes: int = 10
    # Company name shown to the school admin (tenant users see their school's name).
    platform_name: str = "FSS LMS"
    # Cloudflare R2 object storage for large user images (student photos,
    # payment proofs, school background; the logo stays in the DB, owner
    # decision 2027-01-02). Env names exactly as set in Vercel ar-lms-api:
    # R2_ACCOUNT_ID, R2_BUCKET_NAME, R2_ENDPOINT, R2_ACCESS_KEY_ID,
    # R2_SECRET_ACCESS_KEY. All five or none; unset = DB fallback for
    # proofs/backgrounds (app/core/storage/service.py). Never logged.
    r2_account_id: str | None = None
    r2_bucket_name: str | None = None
    r2_endpoint: str | None = None
    r2_access_key_id: str | None = None
    r2_secret_access_key: SecretStr | None = None

    @field_validator(
        "smtp_host",
        "smtp_username",
        "smtp_from_email",
        "smtp_from_name",
        "smtp_security",
        "r2_account_id",
        "r2_bucket_name",
        "r2_endpoint",
        "r2_access_key_id",
        mode="before",
    )
    @classmethod
    def _clean_smtp_text(cls, value: object) -> object:
        if isinstance(value, str):
            return value.strip().strip('"').strip("'").strip()
        return value

    @field_validator("smtp_port", mode="before")
    @classmethod
    def _clean_smtp_port(cls, value: object) -> object:
        if isinstance(value, str):
            return value.strip().strip('"').strip("'").strip()
        return value

    @field_validator("smtp_password", mode="before")
    @classmethod
    def _clean_smtp_password(cls, value: object) -> object:
        # Gmail App Passwords are shown in spaced groups; spaces are not part of it.
        if isinstance(value, str):
            return value.strip().strip('"').strip("'").replace(" ", "")
        return value

    @field_validator("smtp_security", mode="after")
    @classmethod
    def _normalize_smtp_security(cls, value: str) -> str:
        v = value.strip().lower().replace("-", "_")
        return {
            "tls": "starttls",
            "start_tls": "starttls",
            "true": "starttls",
            "yes": "starttls",
            "1": "starttls",
            "false": "none",
            "no": "none",
            "0": "none",
        }.get(v, v)

    def check_safe_to_start(self) -> None:
        """Refuse to boot with unsafe settings. (Not a pydantic validator: its error would
        echo the raw input, including DATABASE_URL and JWT_SECRET.)"""
        if self.dev_mode and self.app_env != "local":
            raise RuntimeError("DEV_MODE is only allowed with APP_ENV=local; refusing to start")
        if self.internal_tenant_secret is not None and (
            len(self.internal_tenant_secret.get_secret_value()) < MIN_JWT_SECRET_LENGTH
        ):
            raise RuntimeError(
                f"INTERNAL_TENANT_SECRET must be at least {MIN_JWT_SECRET_LENGTH} characters; "
                "refusing to start"
            )
        if len(self.jwt_secret.get_secret_value()) < MIN_JWT_SECRET_LENGTH:
            raise RuntimeError(
                f"JWT_SECRET must be at least {MIN_JWT_SECRET_LENGTH} characters; refusing to start"
            )
        platform_secret = os.environ.get("PLATFORM_JWT_SECRET")
        if platform_secret and platform_secret == self.jwt_secret.get_secret_value():
            raise RuntimeError("JWT_SECRET must differ from PLATFORM_JWT_SECRET; refusing to start")
        if not 0 < self.reset_token_minutes <= 30:
            raise RuntimeError("RESET_TOKEN_MINUTES must be between 1 and 30")
        if not 0 <= self.refresh_reuse_grace_seconds <= 120:
            raise RuntimeError("REFRESH_REUSE_GRACE_SECONDS must be between 0 and 120")
        if not 5 <= self.password_otp_minutes <= 10:
            raise RuntimeError("PASSWORD_OTP_MINUTES must be between 5 and 10")
        # Partial SMTP config must not crash boot (mailer treats it as not
        # configured), but a present value that is nonsense is an operator typo:
        # refuse rather than silently downgrade TLS or hang on a bad port.
        if self.smtp_security not in ("starttls", "ssl", "none"):
            raise RuntimeError("SMTP_SECURITY must be one of: starttls, ssl, none")
        if not 1 <= self.smtp_port <= 65535:
            raise RuntimeError("SMTP_PORT must be between 1 and 65535")
        if not 0 < self.smtp_timeout_seconds <= 60:
            raise RuntimeError("SMTP_TIMEOUT_SECONDS must be between 0 and 60")


@lru_cache
def get_settings() -> Settings:
    return Settings()
