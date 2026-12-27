# Handoff: M6 security hardening (rate limits, TOTP encryption, Sentry worker, print challan)

- **Milestone:** M6 production + pilot
- **Branch:** `feature/m6-security-hardening` (from `develop` 8350b83)
- **Feature flag:** none (security hardening; every piece env-gated or fail-safe off)
- **Goal (one line):** Close the pre-deploy auth gaps (PROGRESS open items, runbook §4/§6/§11)
  without any chance of locking the owner out of the live platform login.
- **Scope / out of scope:**
  - Backend: forgot-password rate limit; platform login/TOTP rate limit + queue + generic
    lock response; TOTP secret encryption at rest (migration 0033, fail-safe); Sentry worker
    wiring + `before_send` scrubber; challan print-data check.
  - Frontend (next step): Sentry web wiring; browser-print 3-up challan; forward the real
    visitor IP to the API as `x-internal-client-ip` alongside the existing internal tenant
    headers (same shared secret), for school + platform calls.
  - Out: edge/WAF limits, Redis-backed limiter, email provider, deploy/Neon (owner steps).
- **Status:** backend ☑ · frontend ☑ · pwa-mobile ☐ (mobile-360 verified in QA) · security ☑ PASS · qa ☑ READY FOR OWNER · owner ☐

Each agent appends its section below. Don't delete earlier sections. If you send work back, add a new dated section instead of editing an old one.

**Keep it short (later agents read this file):** ≤ 40 lines per section; start with the verdict; bullets, not prose; file paths instead of code snippets; command + pass/fail counts instead of pasted output.

## Lead spec (2026-12-27)

- Client IP: peer address only; `X-Forwarded-For` never trusted. `x-internal-client-ip` is
  honoured only with a valid `INTERNAL_TENANT_SECRET` (constant-time, same trust as the
  tenant host). Until the web forwards it, per-IP limits see the web server — thresholds are
  sized for that shared address; per-identifier limits are the primary control.
- Limiters are in-process fixed windows (per instance on Vercel = best-effort); the DB
  lockouts (school + platform, 5 failures / 15 min) stay authoritative. Keys are hashed.
- Forgot-password: always the same 202 body, limited or not; limits only stop token + mail.
- Platform login: locked/disabled/wrong/unknown all return the same generic 401 (the old
  locked-email 429 leak is gone); per-IP failure limit returns a generic 429.
- TOTP encryption: AES-256-GCM, `enc:v1:` prefix, key from `TOTP_ENCRYPTION_KEY`
  (base64/hex 32 bytes; optional `TOTP_ENCRYPTION_KEY_OLD` for rotation). Key unset/invalid
  ⇒ legacy plaintext keeps working, nothing breaks; secrets encrypt on next successful
  login / CLI create / CLI reset once the owner sets the key. Undecryptable ⇒ generic 401,
  no lockout counting, server log line without the secret.
- Sentry: `SENTRY_DSN` unset = no-op everywhere; scrubber strips bodies/headers/cookies/
  user and sensitive keys/values before send; worker tagged `service=worker`.
- Challan print: existing `GET /fees/challans/{id}` detail already carries the 3-up data;
  no new endpoint unless frontend proves a gap.

## Backend (2026-12-27)

Verdict: DONE, ready for frontend → security → qa. No push/merge/deploy/Neon done.
- `app/core/ratelimit.py`: in-process fixed-window limiter (hashed keys, bounded,
  fake-clock testable). Per-process = best-effort on Vercel; DB lockouts authoritative.
- Forgot-password (`app/auth.py`): 5/hr per school+username, 30/hr per school+IP,
  200/hr per school; always identical generic 202, limited = no token/mail.
- Platform login+TOTP (`app/platform/auth.py`): FairQueue (2 running, 503 when full,
  queue before DB connection); failures 20/15min per IP (generic 429 + Retry-After),
  10/15min per email, 10/15min per admin TOTP (generic 401); locked/disabled/unknown/
  wrong all same 401 (old locked 429 leak closed, test updated). DB lockout unchanged.
- Client IP (`app/core/tenancy.py`): peer only; `x-internal-client-ip` honoured only
  with valid `INTERNAL_TENANT_SECRET`; X-Forwarded-For never trusted. Frontend must
  forward it (school + platform) or per-IP limits count the web server (thresholds sized for that).
- TOTP encryption (`app/platform/totp_crypto.py`, migration 0033): AES-256-GCM
  `enc:v1:` + `totp_secret_encrypted` flag/check + fss_platform UPDATE grant for
  re-encryption. Key unset/invalid = legacy plaintext works, nothing breaks; set
  `TOTP_ENCRYPTION_KEY` (base64/hex 32B) and secrets encrypt on next login / CLI
  create / new CLI `reset`. Wrong/missing key on encrypted row = generic 401, no
  lockout counting. `TOTP_ENCRYPTION_KEY_OLD` supports rotation. Never logged.
- Sentry (`app/core/monitoring.py`, `app/worker.py`): worker wired `service=worker`,
  DSN-gated off; restricted `data_collection` (no user/cookies/headers/bodies/query/
  DB data/stack vars) + `before_send` scrubber; release from env/Vercel SHA.
- Challan print: NO new endpoint. `GET /fees/challans/{id}` (fees.view, branch-scoped)
  has student/class/section, items, previous_balances, totals; payable =
  balance+previous_balance (void = print nothing payable); copies Bank/School/Parent
  (templates/challan.html). School name/branding + branch name from existing web data.
  Class-wide browser print would need N detail calls (known gap, PDF endpoint exists).
- OpenAPI regenerated (platform 429/503 responses, forgot description).
- Tests: `tests/test_security_hardening.py` (limiter fake clock, IP trust, crypto
  legacy/encrypted/wrong-key/rotation/hex, scrubber, forgot limit, legacy login,
  encrypt-on-login, wrong-key no-lockout, CLI create/reset encrypted, IP 429,
  normal use) + monitoring/internal-tenant/openapi: 26 passed. Platform+auth
  suites: 55 passed, 1 failed on intentional totp UPDATE grant (test updated, rerun
  passes). Ruff/format clean; mypy clean on touched files (4 pre-existing errors in
  untouched test files). Local DB migrated to 0033.
- OWNER / deploy order: apply migration 0033 to Neon BEFORE deploying this branch
  (login UPDATE references the new column); then set `TOTP_ENCRYPTION_KEY` on the
  platform API (and CLI shell for create/reset) to turn encryption on. Optional:
  `SENTRY_DSN` (+`SENTRY_ENVIRONMENT`) per process. Security review owed (auth).

## Frontend + PWA (2026-12-27)

Verdict: DONE, ready for pwa-mobile → security → qa. No push/merge/deploy/Neon.
- Sentry web (no `@sentry/nextjs` dep — heavy tree + source-map upload for no
  need): minimal env-gated capture POSTing one scrubbed event to the DSN store
  endpoint. Server: `instrumentation.ts` `onRequestError` (request/headers/body
  never read) via `lib/monitoring/{server,capture,scrub}.ts`; client:
  `app/error.tsx` only if `NEXT_PUBLIC_SENTRY_DSN` set. Scrubber mirrors the
  API's; no user/cookies/headers/body/query sent, stack = locations only. Env:
  `SENTRY_DSN` (+`SENTRY_ENVIRONMENT`/`APP_ENV`, `SENTRY_RELEASE`/Vercel SHA),
  optional `NEXT_PUBLIC_SENTRY_DSN` (+`_ENVIRONMENT`/`_RELEASE`). Unset = no-op;
  `next build` verified with DSN unset.
- Challan print: `/admin/fees/challans/[id]/print` (fees.view, same
  `GET /fees/challans/{id}`), Print button on the challan screen opens it
  (void included). Bank/School/Parent 3-up on one A4 landscape sheet
  (`components/fee-desk/challan-print-sheet.tsx`, `@page challan` in
  globals.css, print-color-adjust exact), 5 branding colours, items/previous
  lines/paid/balance/total payable (live balance+earlier, = PDF template),
  void/paid/nothing banners, signature lines, Print → Save as PDF guidance.
  Preview scrolls inside its wrapper at 360px (no page overflow, verified).
  Class print stays the class PDF (note on page; browser version = N calls).
- Client IP: `lib/client-ip.ts` derives the visitor IP only from
  platform-injected headers — Vercel (`VERCEL=1`: `x-vercel-forwarded-for`/
  `x-real-ip`) or owner opt-in `TRUST_PROXY_HEADERS=1` (proxy must overwrite
  XFF; append-only = spoofable, documented in file). Default: forward nothing.
  Sent as `X-Internal-Client-Ip` only with `INTERNAL_TENANT_SECRET`
  (`lib/internal-tenant.ts`) on school (tenant/auth/callWithAuth/refresh incl.
  proxy + refresh route) and platform (`platformClient`) calls; secret/IP
  never reach the browser. Gap: no-secret own-VPS forwards no IP — set secret.
- Rate-limit UX: `lib/retry-after.ts` parses `Retry-After` (seconds/HTTP-date,
  clamped) into one generic "Too many tries just now. Please wait about …"
  message — no account/lock/existence wording (old "account is locked" text
  removed). Wired: platform login/TOTP (429+503 queue), platform `pcall` 429,
  school login/forgot/reset/change-password 429. Forgot stays generic-202.
- Tests: new vitest for scrub/capture, client-ip, retry-after, internal
  headers, challan print model. Full web suite 363 passed (53 files), tsc +
  eslint + `next build` (DSN unset) clean.
- Screenshots: `~/workspace/AR-LMS-v2-screenshots/m6-security-hardening/`
  desktop, mobile 360, print-media, A4-landscape PDF (842×595pt, 1 page).

## Security (2026-12-27)

Verdict: **SEND BACK** to backend + frontend (3 medium; no critical/high).
- [MEDIUM] TOTP rotation key confusion: `totp_crypto.py:60-99` treats OLD as
  current when current is unset/malformed (`encryption_enabled()` true, new
  secrets encrypt under OLD, CLI warning `scripts/platform_admin.py:82`
  suppressed); removing OLD then locks the admin out. Fix: encrypt only with a
  valid current key, OLD decrypt-only; test old-only + bad-current+old.
- [MEDIUM] Sentry scrubber leaks (probe-verified): undashed CNIC, spaced
  `+92 3xx…` phone, opaque urlsafe tokens, argon2 hashes, base32 TOTP secrets,
  dashed UUIDs; API `monitoring.py:24-65` leaves `transaction`/`culprit`
  unscrubbed, web mirrors it (`lib/monitoring/scrub.ts:13-21`, `capture.ts:78-81`,
  pathname UUIDs via `app/error.tsx:22`). DSN still unset — fix before enabling
  (runbook §4); disable leftover `data_collection` graphql/gen_ai/mcp/queues too.
- [MEDIUM] New owner-lockout paths vs the goal: `platform/auth.py:63` queue
  `per_key=10, per_source=5` — 2 IPs fill it, owner gets sustained 503; `:67,105-109`
  20 IP failures/15min blocks the owner when IP forwarding is off (shared
  web-server address) via 20 unknown-email failures, repeatable. Resize/rethink; add queue-fill test.
- [LOW] `ratelimit.py:39-45` 10k cap evicts oldest counters (flood resets limits);
  fixed-window 2x bursts; per-process Vercel limits multiply (documented).
  Migration 0033:42 `fss_platform` UPDATE on `totp_secret`: compromised platform
  process/SQLi can replace an admin's TOTP (password still needed) — residual or
  restrict; AAD not bound to admin row; legacy plaintext until each admin logs in.
- [LOW] Runbook: no 0033-before-deploy order or key backup/rotation/rollback
  procedure; §4/§9 stale on web Sentry. `client-ip.ts:48-50` `x-real-ip` fallback
  spoofable if proxy only overwrites XFF; DSN parser accepts `http://`.
- Verified good: forgot generic 202, host-scoped keys, no body enumeration;
  platform locked/disabled/unknown/wrong = same generic 401, argon2 burned; XFF
  never trusted, internal IP only with >=32-char secret, constant-time; AES-GCM,
  legacy fallback, wrong key = generic 401, no lockout counting; migration
  additive, downgrade refuses encrypted rows; challan print = fees.view +
  branch-scoped detail, payable = balance+previous (= PDF), void = nothing
  payable; no secrets in diff/logs; tenant isolation untouched.
- Tests re-run: API unit subset 10 passed; web targeted 22 passed. DB
  integration not re-run: local Postgres down, `.env` points at Neon (untouched).
  Sentry `data_collection` init verified (sentry-sdk 3.1.0).
- Deploy order mandatory: migration 0033 on Neon BEFORE this code (login UPDATE
  + CLI use the new column; code-first = platform login 500s). Back up
  `TOTP_ENCRYPTION_KEY` before setting it: a valid-but-unsaved key encrypts on
  first login, then locks owner out until restored/CLI `reset`. No push/deploy.

## Security SEND BACK fix (2026-12-27)

Verdict: DONE, ready for security re-review → qa. No push/merge/deploy/Neon.
- [MEDIUM 1] TOTP OLD decrypt-only (`totp_crypto.py`): encrypt/`encryption_enabled`/
  `needs_migration` use only a valid current key; old-only or bad-current+old stores
  plaintext, CLI warning fires (`platform_admin.py` wording says OLD never encrypts),
  existing old-key ciphertext still decrypts. Tests: old-only, bad-current+old.
- [MEDIUM 2] Sentry scrubbers API+web mirrored (`monitoring.py`, `lib/monitoring/scrub.ts`):
  undashed CNIC, spaced/dashed `+92`/`0300` mobiles, opaque urlsafe tokens (32+ run),
  argon2 hashes, base32 TOTP (plain+grouped, otpauth/enc:v1 too), dashed UUIDs;
  API also scrubs transaction/culprit/spans/fingerprint + request pathname, web
  transaction/pathname likewise. `data_collection` all categories off (graphql/
  gen_ai/mcp/queues/frame_context_lines=0 added). Web DSN https-only (http only
  localhost dev). Tests both sides incl. init kwargs capture.
- [MEDIUM 3] Owner lockout (`platform/auth.py`): per-IP failure block REMOVED (shared
  web-server/NAT address let unknown-email floods block the owner); per-email/
  per-admin limiters + DB lockout (5/15min) authoritative. Queue resized
  running=2 (argon2 bound unchanged), per_source=12, per_key/total=60, wait=4s
  (< web 5s timeout): 2 flooding addresses hold ≤24 places, owner admitted FIFO
  (~2.4s worst), refills cannot jump ahead. Cheap checks (email/TOTP limiters,
  challenge decode) moved pre-queue so same-identifier floods never occupy places.
  Platform 429 response gone (OpenAPI regenerated); web 429 handling kept defensive.
  Tests: queue-fill unit (2 addresses full, owner admitted, max running=2) +
  integration 40 unknown-email failures then owner login succeeds same address.
- [LOW] Runbook: 0033-before-deploy order (§5.1/§5.2), TOTP key backup/rotation/
  rollback (§6), web Sentry wired (§4/§11), browser-print challan (§9).
  `client-ip.ts`: no `x-real-ip` fallback in TRUST_PROXY_HEADERS mode (spoofable
  if proxy only overwrites XFF); Vercel fallback kept (platform-overwritten).
- Residual (accepted, documented in code): one shared address holding all 12 of
  its queue places at the owner's arrival instant can still 503; retry queues FIFO.
  Same-email concurrent attempts pass the pre-queue check until failures record.
- Tests: API unit 15 passed (limiter/IP/crypto/scrubber/queue) + monitoring/openapi
  7 passed; ruff/format/mypy clean on touched files. Web full suite 367 passed
  (53 files), tsc + eslint clean. DB integration NOT re-run: `.env` points at Neon
  (untouched, per instructions); new/changed integration test collected only -
  qa/security to run it against the local DB.
- Deploy order unchanged and mandatory: migration 0033 on Neon BEFORE this code;
  back up `TOTP_ENCRYPTION_KEY` before setting it (runbook §5.1/§6).

## Security re-review (2026-12-27, up to 02a36a3)

Verdict: **PASS** - all 3 mediums fixed; no new critical/high/medium. No push/deploy/Neon.
- [MEDIUM 1 FIXED] TOTP OLD decrypt-only (`totp_crypto.py`): encrypt/`encryption_enabled`/
  `needs_migration` use only a valid current key. Independently probed: old-only and
  bad-current+valid-old => `encryption_enabled()=False`, `encrypt_secret()=None`, existing
  old-key ciphertext still decrypts, rotation re-encrypt flag set. CLI warning fires.
- [MEDIUM 2 FIXED] Sentry scrubbers API+web mirrored: probed undashed CNIC, spaced
  `+92 300 ...`, opaque urlsafe token, argon2 hash, base32 TOTP (plain/grouped/lower),
  dashed UUID, email - all redacted, incl. `transaction`/`culprit`/request pathname;
  user/headers/cookies/body stripped. `data_collection` every category off (test-captured
  init kwargs). Web DSN https-only (localhost http dev), no `x-real-ip` fallback in
  TRUST_PROXY_HEADERS mode. DSN still unset everywhere = no-op.
- [MEDIUM 3 FIXED] Owner lockout: per-IP failure block removed; per-email/per-admin
  limiters + DB lockout (5/15min) authoritative; queue running=2, per_source=12,
  per_key/total=60, wait=4s, cheap checks pre-queue. Queue-fill unit test (2 flooding
  addresses, owner admitted FIFO, max running=2) + integration 40 unknown-email
  failures then owner login succeeds from same address - both in the green suite below.
- [LOW residual] Scrubber variants still pass: spaced CNIC (`35202 1234567 1`),
  parenthesised/dotted phone (`+92 (300) ...`, `0300....`). Backstop only (bodies/
  headers/locals off, DSN unset); widen before enabling Sentry if wanted.
- [LOW residual] Malformed stored TOTP secret (non-base32 plaintext, only reachable by
  manual DB write - app writers store valid base32/`enc:v1:`) makes `matching_step`
  raise => 500 instead of generic 401 (found live-local, see QA). No lockout counting,
  queue-bounded; guard in a later slice.
- [LOW residual, previously accepted] Limiter 10k eviction, fixed-window 2x bursts,
  per-process Vercel limits, `fss_platform` UPDATE on `totp_secret` (0033), AAD not
  row-bound, legacy plaintext until each admin logs in, shared-address queue 503 at the
  arrival instant (retry queues FIFO).
- Deploy order unchanged and mandatory: migration 0033 on Neon BEFORE this code;
  back up `TOTP_ENCRYPTION_KEY` before setting it (runbook §5.1/§6).

## QA (2026-12-27)

Verdict: **READY FOR OWNER** (local only; no push/merge/deploy/Neon done).
- DB integration vs local portable Postgres only (`.env.local-test`, 127.0.0.1:5433,
  hosts asserted before running; Neon untouched), migration head 0033:
  `uv run pytest -q` = **480 passed, 1 deselected** (13m24s). Deselected:
  `test_monitoring.py::test_monitoring_on_with_dsn` - real sentry-sdk init against a
  fake `example.invalid` DSN trips the egress approval card; its init-kwargs behaviour
  is covered by the fake-SDK `data_collection` test in the green run. (First full run
  was stopped at that card; the pending `example.invalid` approval can be declined.)
- Web: `vitest run` **367 passed (53 files)**; `tsc --noEmit` clean; `eslint .` clean;
  `next build` with DSN unset clean. API: ruff check (app/scripts/tests) + format check
  on touched files clean; mypy clean on touched files (8 files).
- Live-local (stack restarted onto this branch first - it was running pre-M6 code):
  platform legacy-plaintext TOTP login 200 -> 200 with no key set, stored secret stays
  legacy (`totp_secret_encrypted=false`, no `enc:v1:`); unknown email vs wrong password
  = identical generic 401; forgot-password existing vs nonexistent username = identical
  202 body; Sentry off by default (`init_monitoring` False without DSN, API/platform/
  web all boot and serve). Note: the local dev super-admin row had been polluted to a
  1-char secret by an earlier grant probe (500 on TOTP step - the LOW above); restored
  from the dev seed (dummy data) and the flow then passed.
- Challan print screenshots verified by eye
  (`~/workspace/AR-LMS-v2-screenshots/m6-security-hardening/`): print-media = Bank/
  School/Parent 3-up on one sheet, totals correct (10,000 - 4,000 + 1,500 = 7,500
  payable); desktop + mobile-360 + A4-landscape 1-page PDF present (mobile preview
  scrolls inside its wrapper, amounts reachable, no page overflow).
- Docs fix in this commit: runbook §2 stale "Sentry is not installed" line corrected.
  Untracked `apps/web/AGENTS.md` left untouched (not part of this slice).
- Owner next: approve push/merge; deploy order = 0033 on Neon first, then code, then
  optionally `TOTP_ENCRYPTION_KEY` (backed up first) and `SENTRY_DSN` (verify a scrubbed
  test event per process, runbook §4) - none of that done here.
