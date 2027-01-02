# Handoff: Forgot-password email OTP (frontend)

- **Branch:** `fix/forgot-password-otp` (backend contract: `forgot-password-otp-backend.md`)
- **Status:** backend ☑ · frontend ☑ · pwa-mobile ☐ · security ☑ · qa ☑ · owner ☐
- **Flag:** none — core auth, same as backend.

## Frontend (2027-01-02)

- `/forgot-password` is now one 2-step flow (`components/auth/forgot-form.tsx`):
  step 1 "Username or email" + hint that the code goes to the email the school
  has on file → "Send code"; step 2 shows the neutral message ("If the account
  exists, a 6-digit code was sent to its email. It works for 10 minutes."),
  what the user typed, a big centred 6-digit code input (`inputMode=numeric`,
  `autoComplete=one-time-code`, letter-spacing, `dir=ltr` for Urdu), new
  password + repeat with show-password eye and the existing rules hint up
  front → "Set new password". Success reuses `auth.reset.done` + Sign in button.
- "Send code again" re-calls forgot-password, disabled with a plain countdown
  for 30s after each send (old code dies server-side; resent message says so).
  "Use a different username or email" goes back to step 1, prefilled.
- Actions (`lib/auth/actions.ts`): `forgotPassword` returns `{step:"code",
  values}` on 202 (15s timeout — a real account's 202 waits for the email
  send); new `resetPasswordOtp` maps invalid/expired code → code field error,
  weak password → new-password field via `apiErrorKey` (code stays filled,
  code not consumed), 422 → code format, 429 → rate-limit message, 503 →
  busy, else unavailable. `AuthFormState.step` added.
- Schemas (`lib/auth/schemas.ts`): forgot identifier max 254;
  `resetPasswordOtpSchema` — code `^\d{6}$` after dropping pasted spaces/
  hyphens, `newPasswordRule`, confirm match. `apiErrorKey` learns
  "invalid or expired code".
- i18n: `auth.forgot.*` reworded link→code + 15 new keys in en/roman/ur
  (same keys, plain words); parity test green. Old `/reset-password` link
  page untouched and still works.
- Verified: web unit 106 files / 843 tests (new schema + apiErrorKey cases),
  tsc + eslint on touched files clean. Local stub-API journey (tenant +
  forgot 202 + reset-otp) in Chromium: step1→step2, resend countdown,
  wrong code → field error with code kept, right code → success; overflow 0
  at 1440 and 360. Screenshots: `screenshots/forgot-password-otp/`
  (desktop-1440 + mobile-360, both steps, + mobile Urdu step 1/2).
- Not verified: real API + SMTP end-to-end (needs Abdul's SMTP env + Neon
  0073), real phone one-time-code autofill, e2e-api spec still describes the
  old link flow (QA to update when the API stack runs).

## Next

- Security review (auth surface) + QA, then coordinator merge to develop.
  No push/deploy from this slice.
