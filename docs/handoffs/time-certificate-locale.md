# Times and certificate dates speak the reader's language

- **Branch:** `fix/time-certificate-locale` (local only; coordinator merges/pushes after QA/security/UI-UX)
- **Goal:** the two residuals from `date-locale.md` — `formatTime` AM/PM in Urdu/Roman, and the certificate `{date}` language.
- **Status:** backend PASS · frontend PASS · QA/security/UI-UX pending coordinator

## Audit

- `formatTime` lived in `lib/timetable/rules.ts` with no locale argument, hard-coding `AM`/`PM`. Callers: timetable `PeriodText` (office/teacher/parent grids + day lists + print), exam `paperWhen`, exam roll-slip print. No other wall-clock display exists (namaz/live use `formatDateTime`, already localized; form time inputs are native).
- Certificate print face, office/parent lists and the public verify page already render `issued_on` through `formatDate(…, locale)` — localized since date-locale. The one genuinely English-hardcoded date was the `{date}` placeholder baked into the issued snapshot body: `issued_on.strftime("%d %B %Y")` in `certificates/office.py`, and the issue query never read `tenant_branding.default_locale`.

## Root cause

Same shape as date-locale: the locale is resolved once per request (cookie choice, else school `default_locale`) but the time formatter took no locale argument; and the certificate snapshot — a school document with no reader cookie at issue time — never consulted the school default (the fee-PDF/push precedent).

## Fix

- **Frontend:** `formatTime(value, locale)` now lives in `lib/format.ts` beside the date formatters, locale a **required** argument. English byte-identical (`8:05 AM`). Urdu/Roman name the part of the day in plain school-day speech instead of AM/PM letters: صبح/دوپہر/شام/رات, `subah/dopahar/shaam/raat` (boundaries: <04 raat, <12 subah, <17 dopahar, <20 shaam, else raat), Latin digits. `timeRange(entry, locale)` delegates; timetable `PeriodText` passes `getServerLocale()`, exam bits/print pass the locale they already had. No i18n keys added (formatter words, like Roman month names).
- **Guard:** `lib/format.test.ts` scan now also covers `formatTime`/`timeRange` and scans `lib/` as well as `app/`+`components/` — a locale-less time call, bare reference, or `toLocale*` bypass fails the suite. English shapes and every Urdu/Roman daypart pinned exact.
- **Backend:** `certificates/common.certificate_date(issued_on, locale)` — English/Roman keep the exact original `05 January 2027` shape (Roman month spellings are the plain ones, format.ts precedent), Urdu `5 جنوری 2027` (Nastaleeq month, Latin digits). Issue query also selects `coalesce(default_locale,'en')`; unknown/missing locale falls back to English via `resolve_push_locale`. Snapshot semantics unchanged: reprints match the paper; already-issued certificates keep their baked date.
- **Journey-found:** certificate title/body had no `dir`, so an English template on an Urdu screen reordered bidi. `dir="auto"` on both — direction follows the school's own template language.
- No migration/flag/permission change. AI fix review: root cause (formatter/snapshot never received the locale) fixed at the shared formatter + issue path, not per-screen patches; English output pinned byte-identical both sides.

## Verified (throwaway PG :56031 + API :8071 + web prod :3271, dummy al-noor Urdu-default, Neon/`.env` untouched, torn down)

- Web unit **98 files / 798 passed**, `tsc --noEmit` clean, eslint touched clean, prod `next build` clean.
- Backend certificates + certificate-date **10 passed** (incl. new DB test: Urdu-default school issues `dated 5 جنوری 2026.`), mypy certificates clean; ruff touched clean except two pre-existing findings on untouched lines (`common.py` long `certificate_by_id` line, `office.py` import order — present on develop, left alone).
- Journey **15/15**: Urdu timetable desktop 1440 + 360 RTL (صبح/دوپہر, no AM/PM, overflow 0), Urdu certificate list + print face (snapshot `تاریخ 5 جنوری 2026`, overflow 0), Roman timetable 360 + desktop (`8:00 subah – 8:40 subah`, `1:00 dopahar`, overflow 0), English `8:00 AM`/`1:00 PM` unchanged. Screenshots `docs/handoffs/screenshots/time-certificate-locale/01–06` viewed (Nastaleeq unclipped, bidi reading order correct, school theme unchanged).
- Unverified: real-device rendering; exam roll-slip/paperWhen Urdu times (same formatter + locale path, unit/guard-covered, no dummy exam seeded).

## Backend / frontend verdicts

- **Backend — PASS:** `{date}` follows school `default_locale` at issue (fee-PDF precedent); English snapshot byte-identical; allowlist resolver, no new data/permission/flag; already-issued snapshots untouched.
- **Frontend — PASS:** required locale argument makes the omission unrepresentable; guard scan pins it; English byte-identical; `dir="auto"` keeps template reading order in both directions.

## Residuals

- Daypart boundaries/spellings (dopahar till 17:00, shaam till 20:00) are plain-speech defaults in one table — owner can rename/retime in `lib/format.ts`.
- English template + Urdu-default school: the Urdu date inside an English sentence bidi-orders as `5 2026 جنوری` (mismatched template/default pairing; Urdu template reads correctly, screenshot 03).
- Already-issued certificates keep their English baked date (snapshot rule) — only new issues follow the school language.
- Fatima pilot/flags, online-fees proof decision, real-device — unchanged, owner's.

## UI/UX verdict — PASS

Viewed screenshots 01–06 natively (commit `1de130f`).

- **Urdu RTL (01 desktop, 02 360):** full mirror — sidebar right, profile dropdown top-left, day columns/pills Peer→Hafta right-to-left, bottom nav mirrored on 360. Nastaleeq unclipped everywhere: title, subtitle (wraps cleanly on 360), day headers/pills, buttons, "+ period" and edit links all keep ascenders/descenders with no vertical cropping or overlap. Times read in correct bidi order with daypart words and no AM/PM (`8:00 صبح – 8:40 صبح · کمرہ 12`, Science `1:00 دوپہر`), Latin digits legible, fits one line in grid cell and 360 card. Today pill (آج) sits inside its header. No horizontal overflow at either width.
- **Certificate (03):** Urdu title large and unclipped, no title box; body bidi correct — embedded `Fatima Khan, Grade 5 - B, Al-Noor Public School` and serial read LTR inside the RTL sentence, snapshot date `تاریخ 5 جنوری 2026` in both body and footer. Tenant green border/logo/school name, QR + caption centred, signature line opposite the serial/date block. The instruction card at top is partly under the sticky header only because the shot is mid-scroll; the certificate face itself is fully visible with no clipping.
- **Roman (04 360, 05 desktop):** clean LTR, `8:00 subah – 8:40 subah · Kamra 12` one line at 360; desktop Science wraps `1:00 dopahar – 1:40 dopahar · Kamra 12` to two lines inside its cell — row height absorbs it, nothing clipped or pushed out. Day pills, buttons and bottom nav uncrowded.
- **English (06):** unchanged — `8:00 AM – 8:40 AM · Room 12`, `1:00 PM`, same grid/hierarchy as Roman.
- **Hierarchy / colours / placement:** title → subtitle → section controls → grid in all locales, headings plain text with no title box; subject bold, teacher secondary, time muted, edit in tenant green. Al-Noor green→blue tenant gradient consistent on grid header, active nav and certificate across locales. Human-behaviour placement unchanged: profile dropdown in the top corner (mirrored in RTL), search in the top bar, Show/Print beside the section select, mobile bottom nav.
- **Minor, non-blocking, pre-existing:** Roman sidebar label ellipsises (`Classen aur mazame…`) — unrelated to this slice. Certificate face keeps its large print whitespace between body and QR, as designed.

No product code changed by this check; verdict appended to this handoff only. No push.

## Security verdict — PASS (commit 1de130f vs develop f6c7510)

- **No permission/flag/tenant/migration change:** 20 files, none a migration, schema, guard or flag definition; the only flag/permission hits in the diff are docs wording, the test's existing `_flags_on` helper, and an unchanged `can` import context line. Issue endpoint keeps `guard(MANAGE)`; no new endpoint or data surface.
- **`default_locale` read is tenant-scoped:** `office.py` subquery `... FROM tenant_branding b WHERE b.tenant_id = :tenant`, with `:tenant` bound to `db.tenant_id` (CurrentTenantDB), never client input — same pattern as the adjacent school-name/timezone subqueries. Missing branding row → NULL → English.
- **No injection via locale:** the DB value is only read, never interpolated into SQL or output. `resolve_push_locale` is an exact-match allowlist (`ur`/`roman`, else `en`); `certificate_date` branches only on `== "ur"` and takes the month from a fixed tuple indexed by `date.month`, day/year as ints. Frontend `formatTime` matches a strict time regex and exact `ur`/`roman` checks against a fixed daypart table, else AM/PM.
- **Snapshot immutability intact:** `render_body`/`certificate_date` run only at issue; the rendered body is written once by the INSERT into `issued_certificates`. The sole UPDATE on that table (pre-existing, untouched) sets only revoke status/timestamp — title/body are never rewritten, so already-issued certificates and reprints are unchanged.
- **`dir="auto"` introduces no XSS:** static literal attribute; `cert.title`/`cert.body` remain React text children (escaped); no `dangerouslySetInnerHTML`/`innerHTML` in `print.tsx` or anywhere in the diff.
- **Secret scan:** added-lines scan for keys/tokens/private keys/credential URLs/password/secret assignments — clean (no hits).

## QA verdict — READY FOR OWNER (commit 1de130f, independently re-run)

- **Backend cert tests:** throwaway PG :56042 (dummy roles, migrated to 0071, Neon/`.env` untouched, torn down) — `test_certificates.py` + `test_certificate_date.py` **10 passed**, incl. Urdu-default school issuing `dated 5 جنوری 2026.` with no `January`.
- **Web unit:** `lib/format.test.ts` + `lib/i18n.test.ts` + `lib/timetable/rules.test.ts` **43 passed** (3 files).
- **English byte-identical, exhaustive:** new `formatTime(v,"en")` vs the old timetable algorithm over all 1440 minute-of-day values — 0 mismatches; `certificate_date` en/roman/None vs old `strftime("%d %B %Y")` over 1461 days ×3 — 0 mismatches. Urdu months all 12 verified (`5 جنوری 2026` … `5 دسمبر 2026`, Latin digits).
- **Daypart boundaries** probed on the real formatter: 03:59 رات/raat, 04:00 صبح/subah, 11:59 صبح, 12:00 دوپہر/dopahar, 16:59 دوپہر, 17:00 شام/shaam, 19:59 شام, 20:00 رات/raat, 00:00 `12:00 رات` — all as documented, no AM/PM outside English.
- **Guard fails locale-less (inspected + logic replayed):** scan covers `formatTime`/`timeRange` across `app/`+`components/`+`lib/`; `formatTime(x)`, `timeRange(entry)` and bare `.map(formatTime)` each produce an offender, locale calls and the definitions pass; required `locale` argument also makes a bare call a TypeScript error. Grep confirms no remaining locale-less caller and no other hard-coded AM/PM/`strftime` in the touched surfaces.
- **Screenshots 01–06 viewed:** Urdu desktop+360 RTL صبح/دوپہر no AM/PM, no overflow; certificate face `تاریخ 5 جنوری 2026` correct bidi order; Roman `8:00 subah – 8:40 subah`, `1:00 dopahar`; English `8:00 AM`/`1:00 PM` unchanged.
- No defects. Residuals as listed above (daypart retiming owner's, English-template+Urdu-default bidi, already-issued snapshots, real-device, exam roll-slip Urdu journey unseeded — same formatter/locale path, unit+guard covered). No product code changed by QA; no push; source AR-LMS/main untouched.
