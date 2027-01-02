# Handoff: Forgot-password email OTP (backend)

- **Milestone:** core auth (owner ask 2027-01-02)
- **Branch:** `fix/forgot-password-otp` (from develop HEAD; parent merges, no push)
- **Feature flag:** none — core auth like login; inert until SMTP env is set
- **Goal (one line):** school admin, teachers and parents reset a forgotten
  password with a 6-digit code emailed to them (5–10 min expiry).
- **Scope / out of scope:** API + migration 0073 + mailer + client regen done.
  Frontend screens, SMTP credentials, Neon migration and deploy are NOT done.
- **Status:** backend ☑ · frontend ☑ · pwa-mobile ☐ · security ☑ · qa ☑ · owner ☐

## Backend (2027-01-02)

- `POST /api/v1/auth/forgot-password` `{username}` — field name unchanged, now
  accepts **username OR email** (max 254). Always `202`
  `{"detail":"if the account exists, a reset code has been sent to its email"}`
  (unknown / disabled / no-email / rate-limited all identical). Limits kept:
  5/hour per identifier, 30/hour per IP, 200/hour per school. No more reset
  links are minted; old link endpoint `POST /reset-password` stays for compat.
- `POST /api/v1/auth/reset-password-otp` `{username, code, new_password}` —
  `code` must match `^\d{6}$` (else 422). Success `200 {"detail":"password updated"}`,
  all sessions/codes/links revoked. Wrong/expired/used/unknown/rate-limited all
  `400 {"detail":"invalid or expired code"}`. Weak password (only after a correct
  code) `400` with the existing policy message, code NOT consumed. 5 wrong tries
  kill the code; failures limited 10/15 min per identifier+IP.
- Destination email coalesces `users.email` → `staff.email` → `guardians.email`;
  identifier matches username or any of those emails, this school only (RLS).
- Templates: tenant users get school name + `tenant_branding.primary_color`;
  system-admin role gets `PLATFORM_NAME` (default `FSS LMS`). From display name
  = brand (or `SMTP_FROM_NAME` if set), address = `SMTP_FROM_EMAIL`. Text+HTML.
- Storage: `password_reset_otps` (0073, forced RLS, composite FK, no audit_log);
  only HMAC-SHA256(jwt_secret, tenant:user:code) stored. New code kills old ones.
- Mailer `app/core/mailer.py`: env-only SMTP via stdlib (transport protocol);
  partial/unset SMTP = nothing sent + warning log (names only), still 202;
  `APP_ENV=local` + no SMTP logs the code (dev only). Send runs in a thread
  after commit; failure logged by exception type only, still 202.
- Env Abdul must fill (school API only): `SMTP_HOST`, `SMTP_FROM_EMAIL`, and
  `SMTP_USERNAME`+`SMTP_PASSWORD` (both or neither). Optional: `SMTP_PORT`
  (587), `SMTP_SECURITY` (starttls|ssl|none), `SMTP_FROM_NAME`,
  `SMTP_TIMEOUT_SECONDS` (10), `PASSWORD_OTP_MINUTES` (5–10, default 10),
  `PLATFORM_NAME`. Documented in `docs/deploy-live-testing.md` + runbook.
- Tests: `tests/test_password_otp.py` (new) + updated `test_auth.py`,
  `test_security_hardening.py`, leak test includes the new table. Scratch PG16
  migrated 0072→0073; targeted run 35 passed. OpenAPI + TS client regenerated.

### Frontend contract

- Forgot screen: one field labelled "Username or email" → forgot-password;
  on 202 always show the generic message + code entry (never say "not found").
- Code screen: 6-digit input + new password → reset-password-otp with the same
  identifier typed before. Map errors: `invalid or expired code` → "code is
  wrong or expired, request a new one"; weak-password detail → show as-is and
  keep the code field filled (code still valid); 422 → code must be 6 digits.
- "Resend code" = call forgot-password again (old code dies; 5/hour cap —
  after that it silently sends nothing, so show a wait hint after a few tries).
- Code lifetime for copy: 10 minutes default (`PASSWORD_OTP_MINUTES` 5–10);
  say "expires in a few minutes" or read the exact value from owner config.
- i18n: new keys needed for label, code prompt, resend, generic sent message,
  invalid-code message (EN/Roman/Urdu). API `detail` strings stay English;
  map by status + known detail, do not render raw detail except weak-password.
- Note: forgot-password response can take as long as the SMTP send (≤10 s
  timeout) when the account exists; show a spinner, do not time out early.
- Old `/reset-password?token=` page can stay until links age out (30 min max).

### Known residuals for security/QA

- Timing: a real account's 202 waits for the SMTP send, unknown is instant —
  account-existence timing signal (bounded by rate limits). Background send
  was rejected: serverless may kill post-response work and lose the mail.
- Change-password does not invalidate an outstanding code/link (pre-existing
  link behaviour kept); office temp-password (parents) now kills both.
- Identifier matching another account's email resolves that account (username
  match wins); code still goes to that account's own email only.

## Frontend
<pending>

## Security

Reviewed 2027-01-02: **PASS after two fixes** (details in the security report
to the coordinator). Fixed on this branch: (1) a stored email like
`a@x.com, evil@y.com` (free-text forms, no format check) would have mailed the
code to BOTH addresses — destination must now be one bare addr-spec or no code
is minted, and the mailer refuses multi/display-name recipients; (2) an email
shared by two active accounts resolved to an arbitrary one (wrong-account
reset / attempt burn) — a shared email now resolves to nobody, reset by
username still works. Accepted residuals: forgot-password timing (known
account waits for SMTP, unknown is instant — message stays generic, bounded by
rate limits), change-password does not kill an outstanding code, From display
name is the admin-typed school name on the platform address (set
`SMTP_FROM_NAME` + SPF/DKIM alignment to harden), `SMTP_SECURITY=none` and
`APP_ENV=local` code logging are operator choices that must never be set in
production. Verified: HMAC storage, 5-try cap + expiry + single-use under row
locks, session revocation, 0073 forced RLS/grants, header/HTML escaping,
type-only error logging, audit actor (anonymous mint/attempts, user on success).

## QA

Reviewed 2027-01-02: **READY FOR OWNER** (after the security fixes above,
which landed mid-review and were re-verified). Independent probes in
`tests/test_password_otp_qa.py` (12 tests): admin coalesce (staff email →
platform template, login email wins), staff-over-guardian priority with blank
login email + padded staff email trimmed, disabled account (no mail, live
code dies on disable, password untouched), same username+email in two
schools (A's code generic on B, each resets only its own), 4-wrong-then-right
boundary, weak variants (short / contains-username) keep the code,
username-beats-another's-email collision, shared family email resolves
nobody + username reset works, malformed stored email mints nothing, forgot
rate limit (6th sends nothing, 5th code still usable), locked/must-change
account resets and logs in clean, blank/malformed inputs, resend after
expiry. One small fix: code pattern `^\d{6}$` accepted non-ASCII digits
(burned an attempt instead of 422) → `^[0-9]{6}$` + OpenAPI regen (swept
into the security commit 692cd41; platform TOTP has the same latent pattern,
out of scope). `e2e-api/auth-api.spec.ts` updated from the dead link flow to
the code flow (unknown identifier same message, ask by email, wrong code,
confirm mismatch keeps code, single-use via API) — parses/lists/eslint/tsc
clean but NOT run: no Docker/API stack on this machine; run `make e2e`-api
where the stack lives. Tests: backend OTP+QA+auth 65 passed, security/leak
targeted 10 passed, web unit 106 files / 843 passed, tsc + eslint clean.
Not verified: real SMTP delivery, Neon 0073, real-phone autofill (owner env).

## Owner SMTP env (2027-01-02)

Owner added the SMTP_* values in the Vercel `ar-lms-api` project. Env changes
only apply to new deployments, so this note's push triggers the redeploy that
activates them; a real forgot-password email test follows the deploy.
