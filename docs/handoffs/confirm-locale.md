# Confirm/alert/offline-lost messages follow the school default language

- **Branch:** `fix/confirm-locale` (local only; coordinator merges/pushes)
- **Goal:** no-cookie Urdu/Roman-default school hears confirm/alert/offline-lost messages in its own language, like the rest of the screen.
- **Status:** backend PASS (untouched) · frontend PASS · pwa-mobile/UI-UX PASS · security PASS · qa READY FOR OWNER

## Root cause
Render paths already used `useT()` (LocaleProvider: cookie choice, else school `default_locale`), but browser handlers/offline wrappers called bare `getT()`, which reads only the switcher's cookie. No cookie on an Urdu-default school = English dialog inside an Urdu screen.

## Backend (fss-backend verdict: PASS — untouched)
- No API/DB/migration/flag/permission change. Online-fees proof permission untouched. Fatima pilot untouched.

## Frontend (fss-frontend verdict: PASS)
- `lib/fee-desk/offline.ts` `keepOnFailure(t, action, message?)` and `lib/chat/offline.ts` `orLost(t, action)`: caller's `useT()` is now a required first argument (tsc forces every call site; ~50 sites in 22 component files updated mechanically).
- Local wrappers same treatment: parent leave + staff-leave ask/withdraw (`orLost(t, …)` built inside the component), roll-call leave-list + staff-leave office-list (`decide(t)`).
- `components/sign-out-form.tsx`: `useT()` for offline alert + both pending/queue confirms.
- `components/students/login-bits.tsx` `useLeaveWarning`: provider locale via `useLocale()` (stable string dep, guard not re-held per render), cookie fallback only outside the provider.
- `components/platform/school-detail.tsx` limit label takes the screen's `t`. Platform check: `getServerLocale` returns English for platform requests with no cookie, so the console stays English by default; a chosen cookie language now applies to this label too, matching the rest of that screen (previously cookie-only, so it could disagree with its own screen).
- Guard test (`lib/i18n.test.ts`): no bare `getT()` anywhere in app/components/lib except `useT()`'s outside-provider fallback; wrappers must require `t`; confirm/alert/offline keys translated in Urdu+Roman. Behaviour tests: chat + tutor lost messages follow Urdu/Roman `t`.

## PWA / Mobile + UI/UX (verdict: PASS)
- Screenshots `docs/handoffs/screenshots/confirm-locale/` 01 Urdu desktop, 02 Urdu 360, 03 Roman 360 — viewed, dummy seeded schools only, Nastaleeq unclipped RTL, overflow 0 desktop+360. No layout/colour/copy change (Roman shell "Sign out" is the existing roman translation, untouched).

## Security (fss-security verdict: PASS)
- Locale is the provider's allowlisted 3-value enum (cookie `ur`/`roman`, tampered → English, else tenant default through the same allowlist; platform/no-school English). No new cookie/storage/state, no user data in messages beyond existing keys, no cross-request global (locale travels as prop/argument). Journey-verified: cookie `en` wins over Urdu default; tampered cookie → English.

## QA (fss-qa verdict: READY FOR OWNER)
- Web unit **95 files / 778 passed** (was 775; +3 new), tsc clean, eslint on all touched files clean, prod `next build` clean.
- Browser journey **10/10** on isolated throwaway stack (PG :55731 migrated+seeded dummy, API :8071, web prod :3271; al-noor `default_locale=ur`, city-grammar `roman`; Neon/`.env` untouched, torn down after): no-cookie Urdu login → offline sign-out alert in Urdu (desktop+360, `lang=ur dir=rtl`, overflow 0); no-cookie Roman → Roman alert (360, overflow 0); cookie-en and tampered-cookie → English alert.
- Residuals: real-device unverified; online-fees proof decision and Fatima pilot/flags untouched (owner/coordinator).
