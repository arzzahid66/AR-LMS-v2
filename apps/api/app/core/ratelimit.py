"""In-process fixed-window rate limiting for anonymous auth endpoints.

Deliberately simple and dependency-free. Limits are PER PROCESS: on a multi-instance
deploy (Vercel functions) each instance counts separately, so this is a best-effort
brake on abuse and hashing load, never the authoritative control - the database
lockouts (failed_login_count / locked_until) are. Keys are hashed before storage so
usernames/emails/IPs are not kept in memory in plain text. Memory is bounded: expired
windows are pruned and the table is capped (oldest windows evicted first).
"""

import hashlib
import time
from collections.abc import Callable

MAX_KEYS = 10_000


def _hash_key(key: str) -> str:
    return hashlib.sha256(key.encode()).hexdigest()


class FixedWindowLimiter:
    """At most `limit` recorded hits per key per `window_seconds` (fixed window)."""

    def __init__(
        self,
        limit: int,
        window_seconds: float,
        *,
        clock: Callable[[], float] = time.monotonic,
        max_keys: int = MAX_KEYS,
    ) -> None:
        self.limit = limit
        self.window = window_seconds
        self._clock = clock
        self._max_keys = max_keys
        self._hits: dict[str, tuple[float, int]] = {}  # hashed key -> (window start, count)

    def _prune(self, now: float) -> None:
        expired = [k for k, (start, _) in self._hits.items() if now - start >= self.window]
        for k in expired:
            del self._hits[k]
        while len(self._hits) >= self._max_keys:
            oldest = min(self._hits, key=lambda k: self._hits[k][0])
            del self._hits[oldest]

    def check(self, key: str) -> bool:
        """True when one more hit for this key would be within the limit (records nothing).
        For failure-only counting: check before the attempt, `record` only on failure."""
        start, count = self._hits.get(_hash_key(key), (0.0, 0))
        if self._clock() - start >= self.window:
            return True
        return count < self.limit

    def record(self, key: str) -> None:
        now = self._clock()
        hashed = _hash_key(key)
        start, count = self._hits.get(hashed, (now, 0))
        if now - start >= self.window:
            start, count = now, 0
        if hashed not in self._hits:
            self._prune(now)
        self._hits[hashed] = (start, count + 1)

    def allow(self, key: str) -> bool:
        """Record one hit; True when it is within the limit, False when over.

        Over-limit hits are NOT recorded, so a flood cannot extend its own window:
        the window always ends `window_seconds` after the first hit in it.
        """
        if not self.check(key):
            return False
        self.record(key)
        return True

    def retry_after(self, key: str) -> int:
        """Seconds until this key's window resets (0 when not limited)."""
        start, count = self._hits.get(_hash_key(key), (0.0, 0))
        if count < self.limit:
            return 0
        return max(1, int(self.window - (self._clock() - start)) + 1)

    def reset(self, key: str) -> None:
        """Forget a key (e.g. after a successful login)."""
        self._hits.pop(_hash_key(key), None)

    def clear(self) -> None:
        """Forget everything (tests)."""
        self._hits.clear()
