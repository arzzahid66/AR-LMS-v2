# Handoff: Server error messages in the user's language (Urdu/Roman)

- **Branch:** local `develop` in clone `~/workspace/AR-LMS-v2-alerts-home` (push pending — coordinator pushes; not pushed/deployed here).
- **Goal:** no API/server error message shows English when the user chose Urdu or Roman Urdu.
- **Status:** backend ☑ (N/A, below) · frontend ☑ · pwa-mobile ☑ · security ☑ · qa ☑ · owner ☐

## Audit (2026-12-31)

- API side: 503 `HTTPException` mentions, 422 `detail=` sites, 250 distinct detail literals (incl. f-string templates) in `apps/api/app`. The web already maps known refusals to i18n keys (the per-module `*ErrorKey` tables in `lib/**/rules.ts` + `lib/{school,students,fee-desk,roll-call}/errors.ts`); unmapped ones fall back to a status-based translated generic — except 5 raw-detail sites (below).
- **Root cause:** every server action built its translator with a bare `getT()`, which reads `document.cookie` — absent on the server — so all 170 calls in 32 `"use server"` files (plus 2 in server-only `lib/fee-desk/message.ts`) always answered in English, mapped refusals and validation messages included. Client components (112 files, 229 calls) were correct: they read the cookie in the browser. This is the residual the heading slice (`urdu-heading-fallbacks.md`) named.
- Raw English detail could also reach the user at: `lib/school/actions.ts`, `lib/students/actions.ts`, `lib/fee-desk/message.ts` (`sch.err.rejected` + `{detail}`), `lib/platform/actions.ts` (`platform.err.rejected`), `lib/shop/actions.ts` 409 (`shop.err.conflict`), the student-import issue list (`issue.message` fallback), and one mock hostname message in `components/platform/school-domains.tsx`.

## Backend

- **Verdict N/A — no backend change, by design.** The existing pattern is detail-string → `*ErrorKey` → i18n key; only the web server rendering ignored the locale. No endpoint, table, migration, permission, flag or API shape changed; Fatima pilot/flags and the online-fees proof decision untouched (the online-fees/platform files in the diff change locale wiring only). Relevant backend tests on the throwaway stack: `test_auth.py` + `test_openapi.py` **37 passed**.

## Frontend

- **Verdict PASS.** All 32 server-action files + `lib/fee-desk/message.ts` now use `await getServerT()` (locale cookie, `resolveLocale` allowlist). Sync `finish`/`failure`/`message`/`refusal`/`generic`/`bad` helpers became async; call sites await them. No behaviour change beyond the language of returned strings.
- Unmapped API detail goes through new `detailOrPlain(t, locale, withDetail, plain, detail)` (`lib/i18n.ts`): English mode keeps the API's own wording; Urdu/Roman show a plain translated refusal instead of English inside the sentence. Wired at the 5 raw sites above. Import issue fallback shows `issue.message` only in English mode, else new `imp.issue.unknown`; mock hostname message is new `domains.err.hostUsed`.
- 5 new keys (`sch.err.rejectedPlain`, `platform.err.rejectedPlain`, `shop.err.conflictPlain`, `imp.issue.unknown`, `domains.err.hostUsed`) in EN/Roman/Urdu; i18n-diff **4202/4202 both, 0 missing/extra/placeholder-mismatch**.
- Guard tests (`lib/i18n.test.ts`, +4): no bare `getT()` in any `"use server"`/`server-only` lib/app file; no raw `{detail}` interpolation or ungated `issue.message` display outside `detailOrPlain`; `detailOrPlain` behaviour EN/Urdu/Roman; new keys translated in both.
- Tests: web unit **93 files / 715 passed** (was 711), `tsc --noEmit` clean, eslint on all touched files clean, prod build clean.

## PWA / Mobile

- **Verdict PASS.** Isolated throwaway stack (own Postgres 16 :55495, migrate head 0071 + seed, API :8041, web prod :3241, dummy/seed data only, Neon/`.env` untouched, torn down after). Screenshots `docs/handoffs/screenshots/server-error-i18n/` 01–04, all viewed native: wrong-password login error Urdu desktop (01) + Roman 360 (02); mapped "username already taken" refusal Urdu 360 (03) + Roman desktop (04). English error text asserted absent in-page in both modes; English-mode regression shows the English message. Overflow 0 on all four; `dir=rtl lang=ur` / Roman `dir=ltr lang=ur-Latn`. Real-device/installed-PWA unverified (headless only).

## Security

- **Verdict PASS — no new exposure.** Locale comes only from the existing `fss_locale` cookie through the `resolveLocale` allowlist; `getServerT`/`getServerLocale` stay in the `server-only` module (prod build proves no leak into client bundles). No auth/permission/tenancy/money/flag logic changed — diff is locale wiring, one pure helper, 5 message keys, 2 component fallbacks, tests/docs/screenshots. Unmapped API detail is now shown *less* (English mode only), never more. Secret scan of the diff clean; screenshots dummy seed data only.

## QA

- **Verdict READY FOR OWNER.** Counts: web unit **93/715**, i18n test 15 passed (incl. 4 new guards), backend auth+openapi **37 passed**, tsc/eslint touched clean, prod build clean, i18n-diff 4202/4202 ×2, mock e2e shell+responsive+60-ui-shell+61-school-domains **49 passed / 3 skipped** (`FSS_ENV=local`; pnpm absent on this VM, ran via a build/start shim, committed config unchanged).
- AI-fix review (owner rule): root cause fixed for the whole class (172 server-side calls), not named messages; guard tests stop regression. Teammate-approve: same `getServerT()` pattern as the heading/stale-role slices. Blast radius: many files but mechanical, compile/build/unit/e2e/browser-verified; what else could break — async helper call sites (tsc + journeys exercised), English detail loss (kept in English mode, unit-tested).
- Residuals/unverified: unmapped API refusals show a plain translated refusal in Urdu/Roman (specific wording only in English) until someone adds them to a `*ErrorKey` table — the mechanism makes that a one-line mapping + keys; client first-HTML English until hydration (existing design); tenant `default_locale`; real-device/PWA. Next: coordinator push; no migration, no flag change.
