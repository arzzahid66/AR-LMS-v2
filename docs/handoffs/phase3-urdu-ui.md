# Handoff: Phase 3 Urdu UI foundation (opt-in RTL)

- **Milestone:** Phase 3 (PLAN.md "full Urdu UI" — this is the foundation slice, not full coverage)
- **Branch:** local copy `AR-LMS-v2-urdu` off develop `fa34372` (shop+PWA live cc79053); NOT pushed, coordinator batches push
- **Feature flag:** none needed — Urdu is opt-in per device, English stays default for everyone; no school data/API/migration touched
- **Goal (one line):** a user can pick اردو on login/topbar and use a coherent Urdu RTL core (shell, nav, login, school code, dashboard, attendance, fees); everything untranslated falls back to English
- **Scope:** locale infra + switcher + core translations + RTL typography + tests + screenshots
- **Out of scope:** remaining ~3,544 keys (module screens), Super Admin console (stays English/LTR), per-user server-side language preference, Urdu dates/month names, Nastaleeq webfont download
- **Status:** backend n/a · frontend ☑ · pwa-mobile ☑ · security ☑ (self-check) · qa ☑ · owner ☐

## Frontend
- `apps/web/messages/ur.ts` (new): 421 keys translated of 3,965 total (10.6%), typed `Partial<Record<MessageKey,string>>` so invented keys fail typecheck. Fully covered: app, tenantStatus, schoolCode, install banner (pp.pwa), auth, login, role, home, shell, nav (83/83), common, status/gender/relation/feeStatus/method, dash (44/44), att (except P/A/L/Lv letters, kept Latin), students/student, fees, collect, gen, teacher, parent. Latin digits kept for money/dates/challan numbers.
- `apps/web/lib/i18n.ts`: `Locale = "en" | "ur"`, `resolveLocale()` (only exact "ur" opts in), `getDir()`, merged messages with English fallback, `getLocale()` reads the `fss_locale` cookie in the browser so all existing client `getT()` calls follow the choice, `saveLocaleChoice()` (cookie 1yr lax + localStorage mirror).
- `apps/web/lib/i18n-server.ts` (new, server-only): `getServerLocale()`/`getServerT()` from cookies, React-cached per request.
- `apps/web/components/language-switcher.tsx` (new): professional English | اردو pill toggle (primary gradient, aria-pressed, each label in its own script); saves cookie + `router.refresh()`.
- Wiring (surgical): root `app/layout.tsx` sets `<html lang dir>` from server locale (platform host forced en) + localized metadata title; `AppShell` takes `locale` prop (admin/parent/teacher layouts pass it, mock + API modes) and shows the switcher in the parent header / ShellChrome topbar slot (school areas only); login (mock + API), tenant-status/school-code entry, PoweredBy localized + switcher.
- `app/globals.css`: `html[lang="ur"]` Nastaleeq-first system font stack (no webfont download), line-height 1.9 body / 1.7 headings; numeric/tel/email/url inputs stay LTR in RTL. Brand colours untouched; shell already used logical properties, so sidebar/topbar mirror with `dir=rtl` alone.

## PWA / Mobile
- Verdict PASS. Playwright (mock mode, production build) real flow: English login → tap اردو → Urdu login → sign in as اسکول ایڈمن → Urdu dashboard → reload (persists from cookie). Desktop 1280 + 360px: `lang=ur dir=rtl`, 0px horizontal overflow on login, dashboard, school-code entry, fees, attendance.
- Screenshots `~/workspace/AR-LMS-v2-screenshots/urdu-ui/` 01–07 (English login, Urdu login desktop+360, Urdu dashboard desktop+360, reload, school-code 360, fees 360, attendance 360), visually checked: sidebar mirrored right, Nastaleeq clean, Rs amounts/challan numbers Latin and readable, switcher fits 360px topbar.
- Known cosmetic: long Urdu user label truncates in topbar (same truncation behaviour as English); native select arrows sit on the left in RTL.

## Security
- Verdict PASS (self-check). Locale cookie is a plain UI preference (`en`/`ur` only, validated by `resolveLocale`, anything else = English); not httpOnly by design (client components read it), carries no identity/tenant data, `secure` set on HTTPS, SameSite=Lax. No API, auth, tenant or money code touched; platform console cannot be flipped to RTL by the cookie (forced en in root layout).

## QA
- Verdict READY FOR OWNER (foundation slice). `lib/i18n.test.ts` 9 tests: Urdu core strings + placeholders, English fallback for untranslated keys, resolveLocale opt-in rules, server default English, dir rtl/ltr, ur keys ⊆ en keys, placeholder parity for every translated key, core-prefix coverage. Full web unit suite 83 files / 632 passed; `tsc --noEmit` clean; full `eslint .` clean; `next build` (mock mode) clean.
- Known limitation: client components server-render in English, then switch to Urdu on hydration when the cookie is set — one React hydration text-mismatch console error (#418) on first load in Urdu; final UI is correct Urdu and server surfaces (shell/nav/login/dashboard headings) are Urdu in first HTML. Fix in a follow-up slice: migrate client components to a `useT()` context hook (106 files call `getT()` today) or pass locale down.
- Next slices: translate module screens in batches (acd/fd/qb/sch/imp/pr/platform…), Urdu month names in fee/dashboard headings, optional per-user saved preference, owner pilot = just pick اردو on any device (no flag flip needed).
- How owner tries it: open school login → tap اردو (top toggle) → sign in; tap English to switch back. Default for everyone else stays English.
