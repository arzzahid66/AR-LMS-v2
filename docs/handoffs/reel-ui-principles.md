# Reel UI principles applied (2026-12-31, merged to develop fa539e5)

Source: Kartikey Singh reel (30 Dec 2026) — 5 concrete principles, applied
inside owner rules (tenant colours win, page `#f7f8fa`, no title box,
language/sign-out only in top-right profile dropdown, no help box, 360px
no overflow, Urdu RTL, 44px targets). Branch sits on
`fix/pilot-friction-mobile` (5de4951) so friction work is integrated, not
overwritten; that branch is still NOT merge-ready (e2e-api `/home`
expectations pending), so this slice is not merged/pushed/live either.

## Audit findings (before)
- Tokens already tenant-driven; page neutral; KPI numbers strong on API
  dashboard but mock dashboard used one-off 22/28/11px, login/shell 22/15px.
- ~10 text sizes app-wide (xs/sm/base/lg/xl/2xl/3xl/4xl + arbitrary px).
- Off-grid spacing on hero screens: gap-2.5/1.5, py-1.5/2.5/3.5, px-2.5.
- Floating surfaces flat solid (profile dropdown `shadow-xl`, search list,
  drawer); top/bottom bars had ad-hoc blur. Ambient = shadows only.

## What changed, per principle
1. **Hierarchy** — key number dominant: `text-kpi` (28px @360 → 32px
   desktop, tabular) on dashboard students/attendance/fees (API + mock)
   and parent due amount; labels `text-caption` uppercase muted, hints
   muted body. Parent class line demoted to muted; child name heading.
2. **8-point grid** — `--space-half/1/2/3/4` tokens (4/8/16/24/32);
   hero screens' 6/10/14px spacings moved to 8/12/16/24 (12 = half-step);
   section gaps `gap-4 md:gap-6`, card padding `p-4 md:p-6`.
3. **Type scale** — five semantic steps in `@theme`: caption 12 / body 14 /
   title 18 / heading 24 / kpi 28–32. Login + dashboard + shell titles and
   card titles/descriptions migrated; arbitrary 11/13/15/22/28px gone from
   touched screens. Legacy `text-xs..4xl` remain elsewhere, migrate
   screen-by-screen. Urdu leading covers the new steps.
4. **Layered glass, floating only** — `glass-float` utility (88% card,
   blur 16 + saturate, pop shadow, inner top highlight) on profile
   dropdown, search results, top bar, bottom tab bar, drawer, install
   banner, dashboard session pill. Pages/cards stay solid; no title box.
   `prefers-reduced-transparency` + `forced-colors` + print → opaque.
5. **Ambient light** — body keeps neutral `#f7f8fa`; a 7% tenant-tinted
   radial glow falls from the top edge beside the 3px brand accent.
   `ambient-surface` glow under login card + dashboard header (header
   gradient wash reduced 26%→14%). No saturated background anywhere.

Guard: `apps/web/lib/design-tokens.test.ts` (6 tests) pins the five steps,
spacing tokens, neutral page + 7% glow, glass-only-on-floating, kpi usage,
Urdu leading.

## Five-agent check
- Backend: no change (CSS/classes only, no API/DB/flag/migration).
- Frontend: tokens + 12 files (globals, card, both dashboards, parent
  home API+mock, login, auth-page, app-shell, profile-menu, shell-nav,
  install-banner) + guard test.
- QA: web unit **97 files / 780 tests pass**, tsc clean, eslint touched
  clean, prod build clean; mock e2e shell+responsive+60-ui-shell
  **43 passed / 3 skipped** (first run 5 failed only because the local
  server lacked `FSS_ENV=local` for the demo switcher; rerun green).
  Screenshots desktop1440 + mobile360 login/dashboard/dropdown/parent in
  `docs/handoffs/screenshots/reel-ui-principles/` (01–04 ×2), all viewed:
  overflowX 0, body `rgb(247,248,250)`, kpi 32/28px, dropdown glass
  88% + blur(16px) inside viewport. KPI wrap defect found in QA
  (36px wrapped "Rs / 75,000") fixed by capping kpi at 32px, re-shot.
- Security: PASS — presentation only; no data/auth/permission surface,
  no new input, tenant colours still from branding tokens.
- UI/UX: PASS — hierarchy clear at a glance, glass reads as floating,
  ambient subtle, tenant green→blue in shots proves no hard-coded brand,
  44px targets untouched, reduced-motion rule already global.

## Pending / residuals
- Merged to develop with pilot friction (fa539e5); e2e-api expectations
  updated (953f0ce). Post-merge screenshot QA found the KPI label
  "ATTENDANCE TODAY" wrapping mid-word at 360 (icon chip + tracking-wide
  squeezed it): label tracking-normal, icon size-9 on phone, break-normal
  in both dashboards; re-shot desktop1440+mobile360, overflow 0.
  Fatima live sign-in + owner phone test remain owner-side.
- Legacy text sizes on deep screens migrate opportunistically; Fatima
  pilot/flags, real-device glass performance untested.
