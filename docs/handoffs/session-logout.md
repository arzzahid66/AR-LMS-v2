# Handoff: Session logout mid-use

- **Milestone:** pilot friction (core auth)
- **Branch:** `fix/session-logout`
- **Feature flag:** none (core auth, no flag)
- **Goal (one line):** owner is not signed out while working.
- **Scope / out of scope:** refresh-rotation race + refresh timeout + Super Admin session length / no UI change, no new endpoint.
- **Status:** backend ✅ · frontend ✅ · pwa-mobile n/a (no screen) · security ✅ PASS · qa ✅ · owner ☐

## Answer to the owner's question
- School portal: access token 15 min (cookie 14 min), refresh token 14 days, sliding — every rotation issues a fresh 14 days, so an active user should never be signed out.
- Super Admin: 30 min hard session, no refresh — signed out mid-use by design. Now 4 hours.

## Root cause
- Every ~14 min the web proxy rotates the refresh token. Parallel requests from one browser (chat polling every 4s, link prefetches, a second tab) land on different Vercel instances; the in-process single-flight (`lib/auth/single-flight.ts`) cannot see them. First request rotates, second replays the now-revoked token, API treated replay as theft and revoked **all** sessions → logout while using.
- Secondary: refresh call timed out at 5s (cold API instance) and the "unavailable" result was remembered 20s by single-flight, sending the user to the login screen with a valid session.

## Backend
- Migration `0072`: `refresh_tokens.replaced_at` (additive, nullable), set only when rotation revokes a token. Logout / password reset / disable leave it NULL.
- `POST /auth/refresh`: replay of a replaced token within `refresh_reuse_grace_seconds` (30) issues a fresh pair, window fixed from rotation (never sliding); after the window replay is theft and revokes all sessions + drops phones, as before. Expired/disabled still 401 inside grace.
- Grace cannot resurrect a ended session: `revoke_refresh_tokens` (reset/theft/parent-login reset), IAM disable, and logout clear `replaced_at` on all the user's tokens, ending the window immediately.
- Platform `access_token_minutes` 30 → 240 (no refresh token there; TOTP login unchanged).
- Tests (throwaway PG16 :55451, migrations to 0072, Neon/`.env` untouched): `test_auth.py` **32 passed** (grace replay 200 + pair lives; replay after 31s → theft revoke-all; immediate replay after logout still 401). ruff check+format, mypy touched clean.

## Frontend
- Refresh call timeout 5s → 15s (`REFRESH_TIMEOUT_MS`); single-flight takes a `remember` predicate and no longer remembers `unavailable`, so the next caller retries instead of inheriting a stale failure.
- No screen/string change; i18n untouched.
- Tests: web auth/platform cookies + single-flight **22 passed**, tsc/eslint touched clean.

## Security
- **PASS** (independent review): logout/reset/disable resurrection closed by clearing `replaced_at`; grace window fixed not sliding; tenant isolation, hash-only storage intact; platform 4h acceptable (TOTP, Strict httpOnly cookie, token_version revocation).
- Mitigations applied from review: grace 60s → 30s, startup bounds on grace (0–120) and platform minutes (15–720), platform env renamed `PLATFORM_ACCESS_TOKEN_MINUTES` so school `ACCESS_TOKEN_MINUTES` cannot set it.
- Residual (accepted): grace replay mints a branching session (inherent to mint-fresh grace); deploy order = Neon 0072 before API deploy.

## QA
- Backend + web tests above; live verify after merge/push + Neon 0072.
- Owner check: stay signed in past 15 min while clicking around (and Super Admin past 30 min); no mid-use logout.
