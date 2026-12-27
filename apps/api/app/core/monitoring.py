"""Optional Sentry error monitoring, off unless SENTRY_DSN is set.

Privacy: no request bodies, no PII, no tracing by default - school data must not
leave to a third party by accident. Set SENTRY_DSN only in production services.
"""

import logging
import os

logger = logging.getLogger("app.monitoring")
_started = False


def init_monitoring(service: str) -> bool:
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
        environment=os.environ.get("APP_ENV", "production"),
        traces_sample_rate=0.0,
        max_request_body_size="never",
    )
    sentry_sdk.set_tag("service", service)
    _started = True
    logger.info("Sentry monitoring on for %s", service)
    return True
