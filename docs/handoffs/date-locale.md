# Dates and months speak the reader's language

- **Branch:** `fix/date-locale` (local only; coordinator merges/pushes)
- **Goal:** a date inside an Urdu/Roman screen reads in that language — the user's chosen language first, else the school's `default_locale` — instead of always English month names.
- **Status:** backend PASS (untouched) · frontend PASS · pwa-mobile/UI-UX PASS · security PASS · qa READY FOR OWNER

## Audit

`lib/format.ts` hard-coded `en-GB` for `formatDate`/`formatDateTime`/`formatLongDate`/`formatMonth`, so every Urdu/Roman screen showed "31 Dec 2026" / "December 2026" (push-locale residual 3). 102 caller files / ~190 calls; 99 already resolved the request locale for `useT()`/`getServerT()` — the formatters simply never received it. One bypass outside `format.ts`: the user-detail "last login" line hand-rolled `toLocaleString("en-GB", …)` with no time zone (server clock!). Internal `en-CA`/`en-GB` uses (announcements/live/payroll rules, mock clock) compute dates, never display them — left alone. `formatCount`/money keep Latin digits in every language (the `messages/ur.ts` rule). Fee PDFs are backend templates and do not use `format.ts` — untouched (own slice); browser print sheets do use it and now follow the screen language like their labels already did. Certificate issue date is backend `strftime("%d %B %Y")` — residual, same family as fee PDFs.

## Root cause

The locale was resolved once per request (`getServerLocale()`: cookie choice, else school `default_locale`; `useLocale()` on the client) but the shared date formatters took no locale argument, so no caller could pass it even where it was already in scope.

## Fix

- `lib/format.ts`: locale is now a **required** argument to the four date formatters, so TypeScript refuses a new bare call. English keeps the exact previous `en-GB` shapes (pinned by test). Urdu uses `ur-PK-u-nu-latn` (Nastaleeq month/weekday names, Latin digits pinned, 24-hour clock like English — only the words change). Roman has no Intl month names (`ur-Latn` falls back to Urdu script), so plain Roman month names are spelled out and weekday spellings match `messages/roman.ts` (`Jumeraat, 31 December 2026`). Digits decision: Latin everywhere, per the existing `ur.ts` precedent ("amounts, dates and challan numbers read the same in both languages").
- All 102 caller files pass their already-resolved locale; helpers that take `t` now take `locale` beside it (`leaveDays`, `paperWhen`, fee-check banner/last-checked, live attendance panel/row); client sub-cards read `useLocale()`. The last-login bypass now uses `formatDateTime(…, locale)` (also gains the Karachi time zone). No new i18n keys, no migration/flag/permission, backend untouched.
- Guard `lib/format.test.ts`: English shapes pinned exact, Urdu month/weekday + Latin-digit + no-English-month, Roman shapes exact incl. Karachi-midnight instant, and a source scan (app + components) failing on any formatter call without a locale, any bare formatter reference (`.map(formatMonth)` would feed it the index), or hand-rolled `toLocale*` date text.

## Verified (mock-mode prod build, dummy al-noor data, Neon/`.env` untouched)

- Web unit **96 files / 786 passed** (was 95/781; +5 format tests), i18n parity inside the suite, `tsc --noEmit` clean, eslint clean, prod `next build` clean. Backend untouched, so no backend suite.
- Journey **18/18** (prod build, mock data): Urdu parent fees desktop + 360 RTL (دسمبر 2026, آخری تاریخ 28 دسمبر، 2026, no English month), Urdu parent attendance desktop (دسمبر 2026 heading), Roman parent fees + attendance 360 (December 2026, 28 Dec 2026), English parent fees desktop unchanged (December 2026, Due 28 Dec 2026), overflow 0 everywhere. Screenshots `docs/handoffs/screenshots/date-locale/01–06` viewed (Nastaleeq unclipped, Latin digits, no empty-space change, school theme unchanged).
- Unverified: real-device rendering, API-mode screens beyond mock coverage (same formatter + locale path, unit/guard-covered), Urdu long-date on a live screen (unit-pinned; mock diary module is off).

## 5-agent verdicts

- **Backend — PASS:** no backend change needed; `default_locale` already reaches the web tier and `getServerLocale()` already implements user-choice-else-school-default. Fee PDF templates and certificate `strftime` deliberately untouched (separate slice).
- **Frontend — PASS:** required locale argument makes the omission unrepresentable; English output byte-identical; helpers follow the existing `t`-prop pattern with `locale` beside it.
- **QA — READY FOR OWNER:** suites + 18/18 journey above, screenshots viewed, no defect found. Residuals below stand.
- **Security — PASS:** locale comes only from the allowlisted cookie/`default_locale` resolution (`resolveLocale`); formatters switch on exact values and degrade to English, no request input reaches Intl, no new data shown, no permission/flag change.
- **UI/UX — PASS:** Urdu dates sit naturally in RTL with Nastaleeq unclipped at 360 and desktop, Roman reads plainly, overflow 0, no layout/theme change (dates only), English screens identical.

## Residuals

- Fee PDF template language (backend HTML templates) and certificate issue-date `strftime` — own slice, as before.
- `formatTime` (timetable) still shows Latin `AM`/`PM` in Urdu/Roman — time-of-day marker, same Latin-digit family; revisit if the owner wants صبح/شام.
- Roman month names are the plain English spellings Roman-Urdu readers use (no precedent in `roman.ts` to copy); owner can rename in one table if preferred.
- Fatima pilot/flags, online-fees proof decision, real-device — unchanged, owner's.
