# Push notifications ring in the school default language

- **Branch:** `fix/locale-next` (local only; coordinator merges/pushes)
- **Goal:** an Urdu/Roman-default school's phones ring in that language, like every screen the push opens.
- **Status:** backend PASS · frontend PASS (untouched) · pwa-mobile/UI-UX PASS · security PASS · qa READY FOR OWNER

## Audit (locale/privacy residuals, stale-save area left to its agent)

Checked and already covered: print views (challan/result-card/roll-slip/ID-card/certificates/timetable/payslip use `getServerT()`/`useT()`), aria/title/placeholder literals (only URL/code examples), empty states (i18n keys), CSV downloads (fees/staff-attendance reports carry no phone/CNIC), search over masked phone (guarded by the masking permission fragment in students/people + staff), parent screens (guardian-linked children only), hardcoded JSX English outside platform console (none found), email (password-reset mailer is a stub, no user text), SMS (none).
Residuals left, by value: **(1) push bodies English-only — fixed here**; (2) fee PDF templates (`modules/fees/templates/*.html`) English-only incl. month/day filters — bank-copy convention + RTL layout risk, own slice; (3) `lib/format.ts` dates/months fixed `en-GB` (Urdu parent home shows "31 Dec 2026", screenshot 01) — 340 call sites need locale threading, own slice.

## Root cause

All 9 push senders hard-coded an English `BODY` (announcements, leave requested/decided, chat, diary, exams, fees, website inquiry, live-class parent/teacher) and attendance alerts had `MESSAGES = {"en": ...}` with "Urdu can be added later". Workers never read `tenant_branding.default_locale` (0053), so an Urdu-default school rang parents/staff in English inside an otherwise Urdu product.

## Backend (fss-backend verdict: PASS)

- New `app/core/push_text.py`: generic bodies in EN/Urdu/Roman side by side; `resolve_push_locale` allowlists `ur`/`roman`, anything else English (mirrors web `resolveLocale` + 0053 check constraint); English wording byte-identical to before.
- Each sender's existing school query now also selects `coalesce(b.default_locale, 'en')` (same `tenant_branding` join it already had for the logo) and takes its body from `push_text.body(key, school.default_locale)`. Module `BODY`/`BODIES`/`BODY_PARENT`/`BODY_TEACHER` remain as English aliases, so existing tests/imports are unchanged.
- Attendance alerts: Urdu + Roman `MESSAGES` added (same keys/placeholders), `message(..., school.default_locale)`; unknown language falls back to English instead of `KeyError` in the worker.
- Recipient device choice (web cookie) is unknowable to the worker; school default is the signal, same rule as a no-cookie web request. No migration/flag/permission change; online-fees proof permission untouched; Fatima pilot untouched.

## Frontend (fss-frontend verdict: PASS — untouched)

No web code changed. Web unit 95/779, tsc clean, i18n parity 4239/4239 both languages, prod build clean.

## PWA / Mobile + UI/UX (verdict: PASS)

Journey 9/9 on throwaway stack (below): Urdu parent home desktop + 360 (`lang=ur dir=rtl`, Nastaleeq unclipped), Roman parent home 360 (`ur-Latn`/ltr), overflow 0 everywhere. Screenshots `docs/handoffs/screenshots/push-locale/01-03`, dummy seeded data only. Push payload itself is not renderable in-browser; its text is proven by the DB test below. Real-device push unverified.

## Security (fss-security verdict: PASS)

Payload content classes unchanged: generic bodies still carry no names/amounts/marks/message text (attendance keeps first name + status as before, now translated); title/icon/url/tag untouched. Locale comes from the school's own DB row (check-constrained) through an allowlist resolver — no request input, no cross-school read (same RLS-scoped school query), no new logging of endpoints/keys. A tampered/unknown stored value degrades to English, never crashes a sender.

## QA (fss-qa verdict: READY FOR OWNER)

- New guard `tests/test_push_text.py` (6 tests): English bodies pinned exact, EN/Urdu/Roman parity + script checks, resolver fallback, attendance placeholder parity + unknown-language fallback, every sender source pinned to read `default_locale` via `push_text` with no hard-coded English body (a future English-only sender fails), and a DB proof: Urdu-default school fee push delivered body == Urdu text, url unchanged.
- Push suites on isolated throwaway PG :55917 (0071 + seed, al-noor `ur`, city-grammar `roman`, Neon/`.env` untouched): fee/announcement/diary/exam/leave/website **29 passed**; attendance-alerts/live-reminders/coverage/push-text **58 passed** (chat push inside coverage). Note: first run died on a full `/tmp` tmpfs (disk, not code); PG moved under workspace and both batches re-run green.
- ruff check + format clean on touched files; mypy strict clean on the 10 touched app files (mypy over the new test also surfaces 4 pre-existing errors in untouched `tests/test_fees_api.py`, imported by the DB proof).
- Residuals: fee PDF template language, `lib/format.ts` date/month locale, recipient-device language for push (needs a stored per-login locale), real-device push, online-fees proof decision, Fatima pilot/flags.
