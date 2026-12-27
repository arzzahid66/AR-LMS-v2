"""Optional Sentry error monitoring, off unless SENTRY_DSN is set.

Privacy (runbook §4): school data must never leave to a third party. No request
bodies (max_request_body_size="never"), no default PII, no tracing, automatic
collection off in every data_collection category, and a before_send scrubber
that strips headers/cookies/user and redacts sensitive keys and value shapes
(emails, dashed/undashed CNIC, spaced Pakistani mobiles, opaque urlsafe tokens,
argon2 hashes, base32 TOTP secrets, dashed/undashed UUIDs, DSNs/DB URLs) from
whatever is left - exception messages, breadcrumbs, extras, contexts, and the
transaction/culprit/request-path fields, which can embed record ids.
"""

import logging
import os
import re
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from sentry_sdk._types import DataCollectionUserOptions

logger = logging.getLogger("app.monitoring")
_started = False

REDACTED = "[redacted]"
_SENSITIVE_KEY = re.compile(
    r"pass(word|wd)?|secret|token|authorization|cookie|api[_-]?key|dsn|database_url|"
    r"cnic|form[_-]?b|phone|mobile|email|totp|otp|jwt|session|credential|private|hash|salt",
    re.IGNORECASE,
)
# Order matters: structured secrets (argon2/otpauth/enc:v1) first, then the
# generic shapes. Mirrored exactly in apps/web/lib/monitoring/scrub.ts.
_VALUE_PATTERNS = (
    re.compile(r"\$argon2(?:id|i|d)\$[^\s'\"]+"),  # argon2 password hash
    re.compile(r"otpauth://\S+"),  # TOTP enrolment URI (carries the secret)
    re.compile(r"enc:v1:[A-Za-z0-9_-]+"),  # encrypted TOTP secret at rest
    re.compile(r"[\w.+-]+@[\w-]+\.[\w.]+"),  # email
    re.compile(r"\b(?:postgres(?:ql)?|redis|mysql)://\S+"),  # DB/cache URLs with credentials
    re.compile(r"https?://[\w.-]+@[\w.-]+/\d+"),  # Sentry-style DSN
    re.compile(r"\beyJ[\w-]+\.[\w-]+\.[\w-]+\b"),  # JWT
    re.compile(r"\bBearer\s+\S+", re.IGNORECASE),  # Authorization value
    re.compile(r"\b\d{5}-\d{7}-\d\b"),  # CNIC, dashed
    re.compile(r"(?<!\d)\d{13}(?!\d)"),  # CNIC, undashed (13 digits)
    # Pakistani mobile: +92/92/0 trunk, optional space/dash groups
    # (+92 300 1234567, 0300-1234567, +923001234567, 03001234567).
    re.compile(r"(?<!\d)(?:\+92|92|0)[\s-]?3\d{2}[\s-]?\d{7}(?!\d)"),
    re.compile(
        r"\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b"
    ),  # dashed UUID (record ids in paths/messages)
    re.compile(r"\b(?:[A-Z2-7]{4} ){3,}[A-Z2-7]{4}\b"),  # base32 TOTP, space-grouped
    re.compile(r"\b[A-Z2-7]{16,}={0,6}\b"),  # base32 TOTP secret (ours: 32 chars)
    # Opaque urlsafe tokens (secrets.token_urlsafe(32) = 43 chars), long hex
    # (hashes, keys, undashed UUIDs) and any other long urlsafe run. Broad on
    # purpose: a redacted long identifier costs a little debuggability, a
    # leaked refresh/reset token costs an account.
    re.compile(r"\b[A-Za-z0-9_-]{32,}\b"),
)


def _scrub_text(value: str) -> str:
    for pattern in _VALUE_PATTERNS:
        value = pattern.sub(REDACTED, value)
    return value


def _scrub(value: Any, key: str = "") -> Any:
    if key and _SENSITIVE_KEY.search(key):
        return REDACTED
    if isinstance(value, dict):
        return {k: _scrub(v, str(k)) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_scrub(v) for v in value]
    if isinstance(value, str):
        return _scrub_text(value)
    return value


def scrub_event(event: Any, hint: Any = None) -> Any:
    """Sentry before_send: keep the error shape, drop everything identifying."""
    event.pop("user", None)
    request = event.get("request")
    if isinstance(request, dict):
        for field in ("data", "headers", "cookies", "query_string", "env"):
            request.pop(field, None)
        if isinstance(request.get("url"), str):
            request["url"] = _scrub_text(request["url"].split("?")[0])
    # transaction/culprit are route names or paths and can embed record ids
    # (dashed UUIDs in a pathname); spans/fingerprint likewise. Scrub them all.
    for field in (
        "extra",
        "contexts",
        "tags",
        "breadcrumbs",
        "exception",
        "message",
        "logentry",
        "transaction",
        "culprit",
        "spans",
        "fingerprint",
    ):
        if field in event:
            event[field] = _scrub(event[field])
    return event


# sentry-sdk v3: automatic collection OFF in every category, not just the ones
# we use today - omitted categories default to collecting (graphql/gen_ai/mcp
# inputs+outputs, queue payloads, 5 source-context lines around each frame).
# No user info, cookies, headers, bodies, query params, DB query data,
# stack-frame variables (locals can hold passwords/secrets) or source lines;
# scrub_event is the backstop for whatever the error itself carries.
DATA_COLLECTION: "DataCollectionUserOptions" = {
    "user_info": False,
    "cookies": {"mode": "off"},
    "http_headers": {"request": {"mode": "off"}},
    "http_bodies": [],
    "url_query_params": {"mode": "off"},
    "graphql": {"document": False, "variables": False},
    "gen_ai": {"inputs": False, "outputs": False},
    "mcp": {"inputs": False, "outputs": False},
    "database_query_data": False,
    "queues": False,
    "stack_frame_variables": False,
    "frame_context_lines": 0,
}


def init_monitoring(service: str) -> bool:
    """Start Sentry for this process; a no-op (False) unless SENTRY_DSN is set."""
    global _started
    dsn = os.environ.get("SENTRY_DSN", "").strip()
    if not dsn or _started:
        return False
    try:
        import sentry_sdk
    except ImportError:  # pragma: no cover - dependency is pinned
        logger.warning("SENTRY_DSN set but sentry-sdk missing; monitoring off")
        return False
    sentry_sdk.init(
        dsn=dsn,
        environment=os.environ.get("SENTRY_ENVIRONMENT") or os.environ.get("APP_ENV", "production"),
        release=os.environ.get("SENTRY_RELEASE") or os.environ.get("VERCEL_GIT_COMMIT_SHA") or None,
        traces_sample_rate=0.0,
        max_request_body_size="never",
        data_collection=DATA_COLLECTION,
        before_send=scrub_event,
    )
    sentry_sdk.set_tag("service", service)
    _started = True
    logger.info("Sentry monitoring on for %s", service)
    return True
