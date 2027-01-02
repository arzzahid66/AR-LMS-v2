"""Outgoing email: password-reset one-time codes (RULES R2.4).

Provider is env-only (Settings smtp_*): any SMTP server works, swapping provider
never touches code. The transport is a protocol so tests (and a future provider)
plug in without changing callers.

- SMTP configured: real mail via stdlib smtplib, multipart text + HTML.
- APP_ENV=local and SMTP unset: the code is written to the API log (dev only).
- Anywhere else, unset or partial SMTP: nothing is sent, a warning is logged
  (missing variable NAMES only, never values), and forgot-password still
  answers its generic 202. The feature is inert until the env is filled.

Two templates: tenant users get their school's name and primary colour; the
school admin (system admin role) gets the platform name (PLATFORM_NAME).
"""

import html
import logging
import re
import smtplib
import ssl
from dataclasses import dataclass
from email.headerregistry import Address
from email.message import EmailMessage
from typing import Protocol

from app.core.config import Settings, get_settings

logger = logging.getLogger("app.mailer")

DEFAULT_PRIMARY_COLOR = "#1E40AF"  # platform default (migration 0032)
_HEX_COLOR = re.compile(r"^#[0-9a-fA-F]{6}$")
# One bare addr-spec, nothing else. Stored emails are free text (no format check
# on the staff/guardian/user forms), so "a@x.com, evil@y.com" or "Name <a@x.com>"
# must never reach the To header: EmailMessage would parse the comma form as
# TWO recipients and mail the code to the second one.
_ADDR_SPEC = re.compile(
    r"^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?"
    r"(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*$"
)


def is_single_email(value: str) -> bool:
    """True only for one bare address (no display name, list, or controls)."""
    return bool(_ADDR_SPEC.match(value.strip()))


@dataclass(frozen=True)
class OtpEmail:
    """One password-reset code to deliver. `brand_name` is the school's name for
    tenant users, the platform name for the school admin (`platform=True`)."""

    to: str
    username: str
    code: str
    expires_minutes: int
    brand_name: str
    primary_color: str
    platform: bool


class Mailer(Protocol):
    def send_password_otp(self, email: OtpEmail) -> None: ...


class MailTransport(Protocol):
    """Delivers a fully built message. Provider swap = new transport or env."""

    def send(self, message: EmailMessage) -> None: ...


class SmtpTransport:
    """Stdlib SMTP. One short connection per message; the caller runs this in a
    thread (asyncio.to_thread) so the event loop never blocks on the network."""

    def __init__(self, settings: Settings) -> None:
        self._settings = settings

    def send(self, message: EmailMessage) -> None:
        s = self._settings
        host = re.sub(
            r"^[a-z]+://", "", (s.smtp_host or "").strip().strip("'\"").split("/")[0], flags=re.I
        )
        timeout = s.smtp_timeout_seconds
        if s.smtp_security == "ssl":
            server: smtplib.SMTP = smtplib.SMTP_SSL(
                host, s.smtp_port, timeout=timeout, context=ssl.create_default_context()
            )
        else:
            server = smtplib.SMTP(host, s.smtp_port, timeout=timeout)
        with server:
            server.ehlo()
            if s.smtp_security == "starttls":
                server.starttls(context=ssl.create_default_context())
                server.ehlo()
            username = (s.smtp_username or "").strip()
            if username and s.smtp_password is not None:
                server.login(username, s.smtp_password.get_secret_value())
            server.send_message(message)


def _header_safe(value: str) -> str:
    """Brand names come from the DB (school name typed by an admin): no CR/LF or
    control characters may reach a header (header injection)."""
    return "".join(c for c in value if c >= " " and c != "\x7f").strip()


def _color(value: str) -> str:
    return value if _HEX_COLOR.match(value) else DEFAULT_PRIMARY_COLOR


def _is_light(color: str) -> bool:
    """A school may pick a pale primary colour; white header text (and a pale
    code on white) would be unreadable, so those switch to dark ink."""
    r, g, b = (int(color[i : i + 2], 16) / 255 for i in (1, 3, 5))
    return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.6


def _copy(email: OtpEmail) -> tuple[str, str, str]:
    """(subject, intro, footer) - the tenant and platform wordings."""
    brand = _header_safe(email.brand_name) or "FSS LMS"
    if email.platform:
        return (
            f"{brand}: your password reset code",
            f"A password reset was requested for the school admin account "
            f'"{email.username}" on {brand}.',
            f"{brand} - school management platform",
        )
    return (
        f"{brand}: your password reset code",
        f'A password reset was requested for the account "{email.username}" at {brand}.',
        brand,
    )


def _text_body(email: OtpEmail) -> str:
    _, intro, footer = _copy(email)
    return (
        f"{intro}\n\n"
        f"Your code is: {email.code}\n\n"
        f"The code expires in {email.expires_minutes} minutes and can be used once.\n"
        "If you did not request this, ignore this email - your password stays unchanged.\n\n"
        f"{footer}\n"
    )


def _html_body(email: OtpEmail) -> str:
    brand = html.escape(_header_safe(email.brand_name) or "FSS LMS")
    _, intro, footer = _copy(email)
    color = _color(email.primary_color)
    header_ink = "#111827" if _is_light(color) else "#ffffff"
    code_ink = "#111827" if _is_light(color) else color
    code = html.escape(email.code)
    font = "font-family:Arial,Helvetica,sans-serif"
    return f"""<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{brand} password reset code</title></head>
<body style="margin:0;padding:0;background:#f3f4f6;{font};color:#111827">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"
 style="background:#f3f4f6;padding:24px 12px">
<tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"
 style="max-width:480px;background:#ffffff;border-radius:12px;overflow:hidden;
 border:1px solid #e5e7eb">
<tr><td style="background:{color};padding:20px 28px;color:{header_ink};
 font-size:20px;font-weight:bold">{brand}</td></tr>
<tr><td style="padding:28px">
<p style="margin:0 0 16px;font-size:15px;line-height:1.6">{html.escape(intro)}</p>
<p style="margin:0 0 8px;font-size:13px;color:#6b7280">Your code</p>
<p style="margin:0 0 20px;font-size:36px;font-weight:bold;letter-spacing:8px;
 color:{code_ink}">{code}</p>
<p style="margin:0 0 12px;font-size:14px;line-height:1.6">The code expires in
<strong>{email.expires_minutes} minutes</strong> and can be used once. Enter it on the
forgot-password screen to choose a new password.</p>
<p style="margin:0;font-size:14px;line-height:1.6;color:#6b7280">If you did not request
this, ignore this email - your password stays unchanged. Never share this code with anyone.</p>
</td></tr>
<tr><td style="padding:16px 28px;border-top:1px solid #e5e7eb;font-size:12px;
 color:#6b7280">{html.escape(footer)}</td></tr>
</table>
</td></tr>
</table>
</body>
</html>
"""


def build_otp_message(email: OtpEmail, from_email: str, from_name: str | None) -> EmailMessage:
    """Multipart text+HTML message. From display name: SMTP_FROM_NAME when the
    operator set one, else the brand (school / platform) name."""
    subject, _, _ = _copy(email)
    from_match = re.search(r"<([^<>\s]+@[^<>\s]+)>", from_email)
    if from_match:
        from_email = from_match.group(1)
    from_email = from_email.strip().strip('"').strip("'")
    if not is_single_email(email.to) or not is_single_email(from_email):
        # Never put the value in the error: it may be the injected payload.
        raise ValueError("recipient and sender must each be one bare email address")
    display = _header_safe(from_name or "") or _header_safe(email.brand_name) or "FSS LMS"
    message = EmailMessage()
    message["From"] = Address(display_name=display, addr_spec=from_email.strip())
    message["To"] = email.to.strip()
    message["Subject"] = subject
    message.set_content(_text_body(email))
    message.add_alternative(_html_body(email), subtype="html")
    return message


class SmtpMailer:
    def __init__(self, settings: Settings, transport: MailTransport | None = None) -> None:
        self._settings = settings
        self._transport = transport or SmtpTransport(settings)

    def send_password_otp(self, email: OtpEmail) -> None:
        message = build_otp_message(
            email,
            from_email=self._settings.smtp_from_email or "",
            from_name=self._settings.smtp_from_name,
        )
        self._transport.send(message)


class DevLogMailer:
    """APP_ENV=local with no SMTP: the code goes to the API log so a developer
    can finish the flow. Never used outside local."""

    def send_password_otp(self, email: OtpEmail) -> None:
        logger.warning(
            "DEV MAIL (local only): password reset code for %s (%s, %s) is %s, expires in %d min",
            email.username,
            email.to,
            "platform" if email.platform else email.brand_name,
            email.code,
            email.expires_minutes,
        )


class NotConfiguredMailer:
    """SMTP unset/partial outside local: send nothing, warn once per request.
    Only the missing variable names are logged, never any value."""

    def __init__(self, missing: list[str]) -> None:
        self._missing = missing

    def send_password_otp(self, email: OtpEmail) -> None:
        logger.warning(
            "password reset code requested but email is not configured (missing: %s); nothing sent",
            ", ".join(self._missing) or "SMTP settings",
        )


def smtp_missing(settings: Settings) -> list[str]:
    """Env names still needed before mail can be sent ([] = configured).
    Username/password are both-or-neither (neither = unauthenticated relay)."""
    missing: list[str] = []
    if not (settings.smtp_host or "").strip():
        missing.append("SMTP_HOST")
    if not (settings.smtp_from_email or "").strip():
        missing.append("SMTP_FROM_EMAIL")
    has_user = bool((settings.smtp_username or "").strip())
    has_password = bool(
        settings.smtp_password and settings.smtp_password.get_secret_value().strip()
    )
    if has_user != has_password:
        missing.append("SMTP_PASSWORD" if has_user else "SMTP_USERNAME")
    return missing


def get_mailer() -> Mailer:
    """FastAPI dependency (tests override it to capture codes)."""
    settings = get_settings()
    missing = smtp_missing(settings)
    if not missing:
        return SmtpMailer(settings)
    if settings.app_env == "local":
        return DevLogMailer()
    return NotConfiguredMailer(missing)
