# Handoff: Spec 70 home-only regression reconciled + profile-dropdown dead link (`fix/spec70-home-only-profile-gate`, local only)

## Root cause (product bug or stale spec? Both, different halves)
- **Stale spec:** the home-only journey set `staff_profile` OFF, then expected a My
  profile link on `/home` and a "Your account" heading. By design (m2 staff-profile +
  staff-alerts-profile-off slices) that flag (+ students module) is what makes both
  My profile routes exist; flag off they 404, `/home` carries the full phone-alerts
  card, and no My profile link is offered. "Your account" is the `/home` heading,
  not the profile page ("My profile"). The home-only exemption itself is sound and
  is about flag ON + menu shrunk to Home alone.
- **Product bug found by the audit:** both layouts passed My profile to the profile
  dropdown **unconditionally**, so with `staff_profile` off (or students module off)
  every admin/teacher login got a top-right account link to a 404 — the one ungated
  My profile link left (home, teacher-day, hints and Manage links all gate already).

## Fix
- `lib/students/flags.ts`: pure `myProfileHref(school, base)` → base only when
  `staffProfileEnabled` (the exact route-guard predicate), else null.
- `app/(admin)/layout.tsx`, `app/(teacher)/layout.tsx`: dropdown My profile only
  when `myProfileHref` non-null; Change password always. Admin guard comment
  corrected to state the flag-off /home-card design.
- Spec 70: home-only journey now `setStaffProfile(true)` + heading "My profile";
  profile-off journey opens the dropdown and asserts no My profile menuitem
  (Change password still there) before following the `/home#phone-alerts` hint.
- No backend/API/flag/migration/permission/i18n change. Fatima pilot flags untouched
  (profile on there = dropdown unchanged). Proof-screenshot owner residual untouched.

## Tests (isolated throwaway PG16 :55495, fresh 0071 + seed, API :8051/platform
:8052/web prod :3251, dummy data only, Neon/`.env` untouched, torn down)
- e2e spec 70: **6 passed** (profile-off incl. dropdown assertion; home-only incl.
  turn-on, menu bounce, spoofed x-pathname, turn-off). Screenshots viewed native:
  17-home-only-my-profile-360 + 01-staff-profile-off-hint-360, no side scroll.
- Web unit full: **92 files / 704 passed** (1 new myProfileHref matrix test).
- `tsc --noEmit` clean; eslint touched files clean.

## AI-fix review
- Root cause, not one case: link existence now keys off the routes' own guard
  predicate at the shared helper, both areas; spec corrected to the designed
  flag semantics instead of weakening the flag to satisfy the test.
- Teammate-approve: yes — pure helper + matrix, e2e both directions.
- Blast radius: profile-on schools byte-identical dropdown; profile-off lose only
  the dead link (alerts card home already /home). Next: frontend/security/QA
  pipeline, coordinator merge; no push.

## Frontend — PASS (2026-12-31)
- Both layouts gate via `myProfileHref` = exact route-guard predicate
  (`staffProfileEnabled`: flag + students module, same check both
  my-profile pages `notFound()` on); Change password unconditional in
  admin + teacher (+ parent unchanged). Other My profile links already
  gated (home, teacher-day, alerts href) — no ungated link remains.
- Profile-on (Fatima) dropdown byte-identical: My profile first, then
  Change password. Language + sign-out only inside profile dropdown
  (app-shell/shell-nav code-checked), no help box in shell, avatar
  top-right only. No new strings: i18n parity roman/ur 4195/4195, 0
  missing/extra/mismatch. Premium gradient pill/menu, 44px targets,
  menu `w-72 max-w-[calc(100vw-1.5rem)]` — no 360 clipping/side scroll.
- Tests rerun: web unit full 92 files/704 passed, tsc clean, eslint
  touched clean; e2e spec 70 **6 passed** on isolated throwaway PG16
  :55496 (fresh migrate + seed, API :8053/platform :8054/web prod
  :3252, dummy data, Neon/`.env` untouched, torn down).
- Screenshots (dummy data, viewed native) in
  `docs/handoffs/screenshots/spec70-home-only/`: 01 teacher dropdown
  profile-off 360 (no My profile), 02 same desktop, 03 teacher
  profile-on 360 (My profile present), 04 admin profile-off desktop.
- No frontend defect found; no product code changed in this review.
  Proof-screenshot `fees.view` residual untouched (owner decision).
  Next: security/QA pipeline, coordinator merge; no push.

## Security — PASS (2026-12-31)
- Gating is subtractive only, not an auth control: new dropdown links are a
  strict subset of the old unconditional pair (My profile removed when
  flag/module off, Change password retained verbatim). No permission,
  role, flag, module, backend, migration or API change in the diff
  (`apps/api`/`infra`/`packages` diff empty) — nothing widened.
- Route guards unchanged and still authoritative: both my-profile pages
  `notFound()` on `!isApiMode() || !staffProfileEnabled(tenant)` — the
  exact predicate `myProfileHref` mirrors, so a typed/bookmarked URL with
  flag or students off still 404s; hiding the link grants nothing, and
  showing it (flag on) grants nothing either (page + API `/staff/me`
  checks decide). Mock-mode layouts pass no accountLinks at all.
- Tenant isolation unchanged: `school` comes server-side from
  `getCurrentTenant()` (API `/tenant` for the host/cookie-selected
  school); flags/modules are not client-supplied, hrefs are literal
  union-typed constants (no user input, open-redirect or XSS surface),
  school switch still clears auth cookies in proxy.
- Spoofed pathname: proxy overwrites `x-pathname` with the real
  `nextUrl.pathname` on every pass-through (incl. refresh path);
  `adminOwnPage` regex is anchored (`^/admin/my-[a-z-]+(/|$)`, absent =
  redirect, fail-closed) and only skips the layout bounce — each my-*
  page keeps its own guard. Spec 70 proves spoofed header still bounces
  `/admin/students` to `/home`.
- Change password path safe: unchanged literal link; page requires a
  signed-in user (`requireUser`, must-change allowed), 404s outside API
  mode; no credential handling touched by this slice.
- Screenshots/logs: all 4 dropdown shots viewed native — dummy seed
  school, `admin`/`teacher` usernames only, no phone/email/CNIC/token/
  secret in image or PNG strings; diff secret-scan clean (only the words
  "Change password"/"Neon untouched" in docs). No new logging.
- Probes: targeted unit rerun staff-profile + school (adminOwnPage) +
  staff alerts **41 passed**; relied on backend+frontend isolated spec
  70 **6 passed** ×2 (profile-off no menuitem, home-only, spoof) — no
  new stack needed, Neon/`.env` untouched. Residual: proof-screenshot
  `fees.view` readability is the owner's decision, untouched here.
  Next: QA, coordinator merge; no push.

## QA — READY FOR OWNER (2026-12-31)
- Independent re-verification on isolated throwaway PG16 :55497 (fresh
  0001→0071 + seed, API :8055/platform :8056/web prod :3253, dummy data
  only, Neon/`.env` untouched, torn down). No product code changed.
- Journey (new permanent test in spec 70, spec now 7 tests; prior spec
  covered only the teacher dropdown): profile OFF — admin + teacher
  dropdowns have no My profile, Change password present, typed
  `/admin/my-profile` + `/teacher/my-profile` show "Page not found";
  profile ON (Fatima-like, flag + students) — both dropdowns unchanged
  (My profile first, Change password second) and both pages open from
  the dropdown; home-only staff reachable (existing test, menu bounce +
  spoofed x-pathname included).
- Counts: regression specs 70–79 in sequence **24 passed**; web unit
  92 files/704 passed; `tsc --noEmit` clean; eslint touched files clean.
- Screenshots 360 viewed native, no side scroll/clipping:
  `~/workspace/AR-LMS-v2-screenshots/spec70-home-only-qa/` qa-01..08
  (teacher/admin dropdown off, admin/teacher dropdown on, both profile
  pages on, both typed-URL not-found) + 17-home-only-my-profile-360.
- Honest note: typed flag-off URL is a soft-404 (HTTP 200, streamed
  shell) with the not-found page rendered — pre-existing app-wide
  behaviour, house specs 47/54 assert the same way; not introduced by
  this slice, no profile data shown. True-404 status would be a
  separate shell/proxy slice if the owner wants it.
- Residual untouched: proof screenshot readable with `fees.view`
  remains the owner's decision. Next: coordinator merge; no push.

## UI/UX — PASS (2026-12-31)
- Viewed native, dummy data: frontend set `docs/handoffs/screenshots/spec70-home-only/`
  01 teacher off 360, 02 teacher off desktop, 03 teacher on 360, 04 admin off
  desktop; QA set `~/workspace/AR-LMS-v2-screenshots/spec70-home-only-qa/`
  qa-01/02 dropdown off 360, qa-03/05 dropdown on 360, qa-04 + 17 profile pages.
- Gating reads correctly with no layout scar: profile off, menu shrinks cleanly
  to Change password first (no empty row/placeholder/gap where My profile was);
  profile on, My profile then Change password, order unchanged. No unmanaged
  empty space introduced; sparse desktop teacher-home/admin-settings areas are
  pre-existing page content, not this slice.
- Premium/enterprise look holds: tenant green-to-blue gradient avatar pill +
  language segmented control, rounded-2xl shadow menu, dense sidebar; no flat/
  cartoon regression. 360 menu fits (`w-72 max-w-[calc(100vw-1.5rem)]`), no
  clipping or side scroll visible; bottom-nav full-page capture overlay in
  qa-02/03/17 is a capture artifact, pre-existing.
- 44px by construction + visually: pill, account links, language buttons and
  sign-out all `min-h-11` (`profile-menu.tsx`, `language-switcher.tsx`).
  Avatar top-right only; language + sign-out only inside the dropdown
  (code-checked `app-shell.tsx`/`profile-menu.tsx`); no help box in shell
  (admin Settings "He…" card behind menu is page content, not a shell box).
- Urdu RTL dropdown: no Urdu dropdown shot in either set — verified by
  construction only (logical `end-0`/`ps-`/`pe-`/`text-start`, no physical
  left/right in profile menu), visual RTL + real-device unverified. Older
  `05-staff-profile-off-home-360-urdu-rtl.png` in QA folder is a prior-slice
  home capture, not this dropdown, and was not counted.
- No UI defect found; no product code changed. Next: coordinator merge; no push.
