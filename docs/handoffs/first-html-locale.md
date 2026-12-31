# Client first HTML is already in the user's language (no English flash)

Root cause (audited, reproduced): server components already rendered
Urdu/Roman (`getServerT()`, `<html lang/dir>` from the cookie), but
every client component called bare `getT()`, which reads
`document.cookie` — absent during server rendering, so client forms
server-rendered English and swapped to Urdu/Roman at hydration.
Measured before the fix: Urdu-cookie login first HTML contained
English "Sign in" + "Username" inside an otherwise Urdu RTL page.
216 of 229 client `getT()` calls were the identical render-path
pattern `const t = getT();` in `"use client"` files, so the fix is a
provider + mechanical hook migration, not a redesign. No backend,
migration, flag or permission change. Owner residuals untouched
(Fatima pilot flags, online-fees proof decision, VPS/domain/secrets).

## Design
- New `components/locale-provider.tsx`: `LocaleProvider` carries the
  root layout's already-computed server locale (cookie choice, else
  the school's `default_locale`) into client components; `useT()`
  translates in that locale from the first server-rendered HTML, so
  hydration matches and nothing flashes. Outside the provider
  (tests/islands) `useT()` falls back to the old cookie behaviour.
- Root layout wraps both branches (school + platform console) in
  `LocaleProvider locale={locale}` — the same locale as
  `<html lang/dir>`, so first paint, shell and forms agree. A tenant
  default locale with no cookie now also reaches client forms (they
  previously rendered English against an Urdu `<html>`).
- Language switcher unchanged: it saves the cookie and
  `router.refresh()`es, so the layout re-renders with the new locale
  and the provider follows.

## Backend (fss-backend verdict: PASS — untouched)
- No API/DB change in this slice; locale is a web-render concern only.
  Backend suite not re-run (slice 1 evidence on the same throwaway PG:
  questionbank+onlineexams+openapi 20 passed).

## Frontend (fss-frontend verdict: PASS)
- All 216 render-path `const t = getT();` across 109 client files
  migrated to `const t = useT();` (identical pattern, script-applied,
  imports adjusted); 4 inline render calls migrated by hand
  (print button, link-pending, chat start, saved note).
- Bare `getT()` remains only where it runs in the browser after
  hydration: `window.confirm/alert` guards and offline lost-connection
  wrappers — cookie locale is correct there.
- Guard test pins it: no `const t = getT();` / `{getT()(…)}` render
  call in any client component, and the root layout must keep
  `<LocaleProvider locale={locale}>`.
- Web unit full **95 files / 775 passed**, tsc clean, eslint on all
  changed files clean (react-hooks included — every migrated call was
  a top-level component hook), prod `next build` clean.

## PWA / Mobile + UI/UX (verdict: PASS)
- Screenshots `docs/handoffs/screenshots/first-html-locale/` 01–05
  viewed native. 01/02 are JavaScript-disabled first paint (exactly
  the server first HTML): Urdu login desktop + 360, Nastaleeq
  unclipped, RTL correct, no English form labels. 03 Roman 360,
  04 English desktop regression, 05 logged-in Urdu question bank 360
  (overflow 0, profile pill top-right, bottom nav Urdu).
- No layout, colour or copy change; tenant gradient unchanged.

## Security (fss-security verdict: PASS)
- Locale value is the layout's allowlisted `resolveLocale` result
  (cookie `ur`/`roman`, else English, else tenant default through the
  same allowlist); a tampered cookie still only changes the owner's
  own language (verified: first HTML English LTR). The provider
  carries a 3-value enum, no user data, no new cookie/storage, no
  `dangerouslySetInnerHTML`. No request-scoped mutable state: locale
  travels as a React prop per request, so concurrent Urdu/English
  requests cannot cross-contaminate (the global-variable shortcut was
  rejected for exactly that race).

## QA (fss-qa verdict: READY FOR OWNER)
- First-HTML proof on the throwaway stack (API :8062, web prod
  :3262, dummy seeded al-noor, Neon/`.env` untouched): `curl` login
  first HTML — Urdu cookie: `lang="ur" dir="rtl"`, English "Sign in"
  0 / "Username" 0 (was 1/1 before), Urdu sign-in present; Roman:
  `lang="ur-Latn"`, "Sign in karen" present; English and tampered
  cookie: English LTR regression clean.
- Browser journey **6/6**: JS-disabled first paint Urdu desktop+360,
  Roman 360, English desktop; logged-in Urdu question bank 360 RTL,
  overflow 0. Screenshots 01–05 viewed.
- Residuals (listed, not scope-crept): browser event-handler
  `getT()` (confirm/alert/offline) still reads the cookie — correct
  after hydration, but a tenant-default-locale user with no cookie
  gets English in those dialogs; login-page server heading uses the
  cookie locale only (tenant-default mismatch pre-exists); platform
  console locale behaviour unchanged. Real-device rendering
  unverified.
- Next: coordinator merge/push; no push from this slice, no migration.
