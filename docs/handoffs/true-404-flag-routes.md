# True 404 for typed flag-off URLs (`fix/true-404-flag-routes`, local)

## Backend/audit (this slice)
- **Root cause:** every flag-gated page calls `notFound()` itself, but below its
  segment's `loading.tsx` Suspense boundary. The shell streams first and commits
  HTTP 200 before the page throws, so the not-found screen arrives inside a 200
  (soft-404, QA note on spec 70). Removing loading boundaries would kill
  streaming UX; checking flags in `proxy.ts` would add a duplicate tenant API
  call to every request with a fail-open/closed dilemma. Neither was needed.
- **Fix:** the three group layouts (admin/teacher/parent) sit above every
  loading boundary and already hold the school, so they re-check the page's own
  predicate via new `lib/flag-routes.ts` (`flagRouteOpen(pathname, school)`,
  pathname from proxy-set `x-pathname`, same house pattern as spec 70) and
  `notFound()` before any byte streams. Page guards stay as the route contract
  and client-navigation backstop. No API/migration/flag/i18n change.
- **Ordering preserved:** after auth (`requireUser`/`parentUser` — anonymous
  typed flag-off URL still 307s to /login, no flag oracle), after the admin
  home-only / teacher no-attendance `/home` redirects, and skipped in parent
  when the parent app itself is off (off-card + phone turn-off replaces
  children by design). API-mode layouts only; mock prototype unchanged.
- **Drift guard:** `lib/flag-routes.test.ts` scans every `page.tsx` guard
  (`!isApiMode() || !<x>Enabled(...)`, 100 pages) and asserts the table closes
  each route all-off and opens it all-on; ungated/unknown/look-alike routes
  (`/admin/staff`, `/admin/staff/new`, `/parent/fees/<id>`, `/admin/chatroom`)
  never 404 from this check; parent routes use the parent predicates
  (portal flag), staff record page gated but list/register not.
- **Verified:** web unit 93 files/709 passed (5 new), tsc clean, eslint touched
  clean, prod `next build` clean. Empirical status check on prod build +
  dummy stub API (tenant/auth-me only, no Neon/`.env`, torn down): flag-off
  `/admin/my-profile`, `/admin/namaz`, `/admin/chat/<id>`, `/teacher/my-profile`,
  `/parent/chat`, `/parent/namaz` -> **404** with not-found page; same routes
  flag-on -> 200; ungated `/admin/staff`, `/parent/fees`, `/parent` -> 200
  flag-off; anonymous flag-off -> 307 /login.
- **Frontend contract:** none — same screens, same not-found page, only the
  HTTP status of a typed/bookmarked flag-off URL changes 200 -> 404. E2E specs
  assert the visible "Page not found" text, not status (platform-host specs
  already assert true 404), so no spec change expected; QA to confirm on the
  isolated stack.
- **Residuals (unchanged/out of scope):** unknown sections (`/admin/<unknown>`)
  still render the `[section]` placeholder with 200 by design; id-format /
  permission / missing-record `notFound()` inside a page can still soft-404
  under its loading boundary; mock mode unchanged. Owner residuals untouched:
  proof readable with `fees.view`, pilot beyond Fatima, VPS/domain/secrets.
- **Next:** frontend/security/QA pipeline, coordinator merge; no push.

## Frontend (this slice) — PASS, no code change
- **Streaming/UX:** guard is a sync predicate on the already-loaded school
  (no fetch, no new Suspense boundary); every `loading.tsx` untouched, so
  normal pages stream exactly as before. The settled flag-off screen is the
  pre-existing root `app/not-found.tsx` (bare, tenant-gradient "Go to start",
  copy already says "not switched on for your school") — the layout guard
  only removes the shell/loading flash before it, no new screen, no shell or
  profile-dropdown regression on normal pages (dropdown profile-off still
  shrinks to Change password + language + Sign out, screenshot 05).
- **Ordering re-verified on prod build + dummy stub API** (tenant/auth-me/
  children only, slug-encoded flag scenarios, no Neon/`.env`, torn down):
  flag-off `/admin/my-profile`, `/admin/namaz`, `/teacher/my-profile`,
  `/parent/chat` -> 404; flag-on admin/teacher my-profile + namaz -> 200
  (parent/chat guard passes, page data shape is stub-only); ungated
  `/admin/staff`, `/admin`, `/parent`, `/home`, `/teacher` -> 200 flag-off;
  anonymous flag-off -> 307 `/login`; home-only admin -> 307 `/home` for
  menu + non-own flag routes, own `/admin/my-profile` flag-off -> 404;
  teacher without `attendance.view` -> 307 `/home`; parent app off ->
  200 off-card on `/parent/chat` and `/parent` (guard skipped, screenshot
  06); look-alike/unknown `/admin/chatroom`, `/admin/no-such-page` -> 200
  placeholder as before. Soft (client-side) navigation to a flag-off route
  still lands on "Page not found" via the page guard backstop.
- **Mock mode:** guard lives only in the API-mode layout branches; mock
  branches byte-unchanged. Mock e2e `shell.spec.ts` (isolated prod server,
  mobile-360): 17 passed, 3 skipped, 3 failed in platform-console/school-
  switcher/scroll tests that need a "Super admin" mock button absent in
  this manual-server env — login/platform code untouched by this slice,
  QA to confirm on the isolated stack.
- **Tests:** web unit 93 files/709 passed, tsc clean, eslint touched files
  clean, prod `next build` clean.
- **Screenshots** (dummy data, `docs/handoffs/screenshots/true-404-flag-routes/`):
  01 not-found desktop, 02 not-found 360, 03 normal staff desktop,
  04 normal staff 360, 05 profile dropdown desktop, 06 parent-off card 360
  — all viewed, zero horizontal overflow at both widths, premium tenant
  gradient unchanged, no flat/cartoon or empty-space regression. Urdu RTL
  not-found not shot (root page uses logical layout only; unverified).
- **Residuals unchanged:** `[section]` placeholder + in-page id/permission
  soft-404 by design/scope; owner residuals untouched (proof readable with
  `fees.view`, pilot beyond Fatima, VPS/domain/secrets).
- **Next:** security/QA pipeline, coordinator merge; no push.

## Security — PASS, no code change
- **No flag oracle:** guard runs only after auth in all three layouts
  (`requireUser`/`parentUser`: anonymous/expired/must-change redirect first,
  tenant fetch after auth), and after the area gates (parent-only -> /parent,
  non-parent -> /home, teacher without `attendance.view` -> /home, admin
  home-only -> /home). Only a signed-in member of that school who already
  passes the area gate can observe flag-off 404 vs flag-on 200 — the same
  state their menu already shows. Root not-found carries no school data.
- **x-pathname spoofing:** proxy overwrites it from `nextUrl.pathname` on
  every path that reaches a guarded layout (prefetch, refresh-rotation and
  non-GET included; matcher excludes only `_next/`/`mock/`/`manifest/`/
  favicon; `/sw.js`/`/offline` render no guarded layout). Even a spoofed or
  absent/encoded pathname fails open to the page's own guard, which still
  `notFound()`s — worst case is the old soft-404 status, never data.
- **Tenant isolation / no widening:** school comes from the existing
  server-side `getCurrentTenant()` (host/slug selection, secret-guarded
  forwarding); pathname carries no tenant input; predicates are pure reads
  of that school's modules/flags. Diff is subtractive only (added
  `notFound()` in 3 layouts + table + test + docs): no API, migration,
  permission, flag or page-guard change, so API authZ is untouched.
- **Route table (independent audit, not just the drift test):** extracted
  every page guard in the app tree — 100 gated pages, all in
  admin/teacher/parent; the table's longest-prefix predicate is exactly
  each page's own predicate for 100/100 (parent chat/namaz/tutor use the
  portal variants), no ungated page sits under a table prefix (no
  over-block), no orphan table entry. Segment-boundary matching keeps
  look-alikes (`/admin/chatroom`, `/admin/staff`, `/admin/staff/new`,
  `/parent/fees/<id>`) open; staff-record regex gates only the record page.
- **Parent app-off:** guard skipped only when `getChildren` is forbidden,
  and that branch never renders children (off-card + phone turn-off, empty
  menu) — no route content leaks; portal-on flag-off parent routes 404.
- **Low (non-blocking, future drift):** the drift test's all-on/all-off
  scan does not pin which predicate a route uses (a swap would pass) and
  only sees the current guard phrasing. Fail-safe direction regardless:
  a wrong table entry can only false-404 or fall back to the page guard's
  soft-404, never open data.
- **Verified:** `flag-routes.test.ts` rerun 5/5; frontend dummy-stub matrix
  relied on (no Neon/`.env` touched). Owner residuals untouched, incl.
  proof readable with `fees.view`. **Next:** QA, coordinator merge; no push.

## QA — READY FOR OWNER (2026-12-31)
- **Verdict READY FOR OWNER** (tests/docs only, no product code):
  independently re-verified on isolated throwaway PG16 :55521 (fresh
  0001→0071 + seed, API :8079/platform :8080/web prod :3279, dummy data
  only, Neon/`.env` untouched, torn down, ports confirmed closed).
- **New permanent spec 80** (`80-true-404-flag-routes-api.spec.ts`,
  7 tests, status asserted via no-redirect request in the signed-in
  context + rendered screen): flag-off typed `/admin/my-profile`,
  `/admin/namaz`, `/teacher/my-profile`, `/teacher/namaz`,
  `/parent/chat`, `/parent/namaz` -> **404** + "Page not found"; same
  routes flag-on -> 200; ungated `/admin`, `/admin/staff`,
  `/admin/staff/new`, `/teacher`, `/parent`, `/parent/fees` and
  look-alike `/admin/chatroom` -> 200 flag-off; anonymous typed
  flag-off -> 307 `/login` (admin + parent, no oracle); home-only
  ordering: non-own `/admin/namaz` + `/admin/students` bounce `/home`,
  own `/admin/my-profile` flag-off -> 404; parent app off ->
  `/parent/chat` + `/parent` 200 off-card. Prior flag/module/perm/
  must-change state restored by the spec.
- **Regression specs 70–79 in sequence: 24 passed.** First attempt
  failed 7 push-hint tests — my stack had no VAPID keys (push off, no
  hint); with dummy VAPID on the API all 24 pass. Env, not a defect.
- **Mock shell failures confirmed env, not defect:** `shell.spec.ts`
  (+60-ui-shell match) without `FSS_ENV=local`: 28 passed/3 skipped/
  5 failed, every failure waiting for the Super admin button or
  school-switcher link that `showDemoSchoolSwitcher()` hides unless
  `FSS_ENV=local`; rerunning exactly those 5 with `FSS_ENV=local` on
  the mock prod server: **5 passed**. Login/platform code untouched.
- **Counts:** web unit 93 files/709 passed, `tsc --noEmit` clean,
  eslint touched + spec 80 clean, prod `next build` clean.
- **Screenshots** 360 + desktop viewed native, no side scroll:
  `~/workspace/AR-LMS-v2-screenshots/true-404-qa/` qa-01 admin 404
  360, qa-02 parent 404 360, qa-03 ungated staff 360, qa-04 home-only
  own 404 360, qa-05 parent off-card 360, qa-06 admin 404 desktop,
  qa-07 ungated staff desktop (dummy seed data only).
- **Residuals unchanged:** `[section]` placeholder + in-page
  id/permission soft-404 by design/scope; Urdu RTL not-found visual
  unverified; owner residuals untouched (proof readable with
  `fees.view`, pilot beyond Fatima, VPS/domain/secrets).
  **Next:** coordinator merge; no push.

## UI/UX — PASS, no code change (2026-12-31)
- **Verdict PASS (docs only):** reviewed all 13 shots native — frontend
  01–06 (`docs/handoffs/screenshots/true-404-flag-routes/`, 1280 + 360)
  and QA qa-01..07 (`~/workspace/AR-LMS-v2-screenshots/true-404-qa/`,
  1280 + 360), dummy/seed data. No side scroll or clipping at either
  width; the only 360 truncation is the staff search placeholder text
  inside its input, Search button fully visible (04, qa-03).
- **Not-found screen (01/02, qa-01/02/04/06):** pre-existing root page,
  unchanged by this slice — clear heading + "not switched on for your
  school" copy, tenant-gradient "Go to start" (violet dummy, teal-green
  Al-Noor), premium, no flat/cartoon. Honest note: it is bare and
  top-aligned with large unmanaged empty space below on desktop and
  360; same for the parent off-card (06, qa-05, top card + blank rest).
  That is pre-existing design, not a regression from the status fix, so
  non-blocking here — a centred-card polish is a future slice if the
  owner wants it, not a reason to hold true-404.
- **Normal pages unchanged:** ungated staff desktop/360 (03/04, qa-03/
  qa-07) keep premium gradient sidebar/active pill, dense enterprise
  cards, bottom nav at 360 (qa-03 nav overlays mid-scroll content in
  the full-page capture only; footer reachable, no clipped control).
  No new empty-space regression vs the pre-slice shell.
- **Profile dropdown (05):** top-right only, profile-off shrinks cleanly
  to Change password + language + Sign out, no empty row/gap; language
  and sign-out live only inside the dropdown, no shell help box.
- **44px (code-checked):** "Go to start" uses `buttonVariants` default
  `min-h-11`; profile pill, menu links, language options and sign-out
  are all `min-h-11`. No sub-44px target introduced.
- **Urdu RTL unverified:** no Urdu not-found/dropdown shot in either
  set. By construction only (`mx-auto max-w-md` root page, logical
  `end-0`/`ps-`/`pe-` in profile menu); visual + real-device RTL
  remains unverified, carried as residual, not claimed.
- **Residuals unchanged:** `[section]` placeholder + in-page
  id/permission soft-404 by design/scope; owner residuals untouched
  (proof readable with `fees.view`, pilot beyond Fatima, VPS/domain/
  secrets). **Next:** coordinator merge; no push.
