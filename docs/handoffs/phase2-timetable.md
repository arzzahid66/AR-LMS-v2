# Handoff: Phase 2 timetable

- **Milestone:** Phase 2
- **Branch:** `feature/phase2-timetable` (from `develop` 801b99d)
- **Feature flag:** module `timetable` + flag `timetable` (both off; pilot-first)
- **Goal (one line):** office builds each section's weekly timetable clash-free; teachers see their week/today; parents see their child's section week.
- **Scope / out of scope:** backend slice only here; frontend/PWA/security/QA follow. No auto-generation/solver, no date exceptions/holidays, no room clash rule, no notifications in v1.
- **Status:** backend ☑ · frontend ☑ · pwa-mobile ☑ · security ☑ · qa ☑ · owner ☐

## Backend (2026-12-27)

- Verdict: done, not pushed/merged/deployed; Neon untouched (migration applied only to local portable Postgres 5433 via `.env.local-test`).
- Migration `0035_timetable_entries` (additive, downgrade→upgrade verified locally): `timetable_entries` tenant_id, composite PK/FKs to sections/subjects/staff, RLS enable+force, audit cols+triggers (incl. audit_log), weekday 1–7 (Mon–Sun), period_no 1–20, start<end wall-clock times, break shape CHECK (break = no subject/staff; lesson = both), room ≤50, label ≤100; unique (tenant, section, weekday, period_no); grants SELECT/INSERT/column-UPDATE/DELETE (current-state config, audit keeps before image). Flag `timetable` seeded `off`. Existing schools' system roles backfilled (admin/principal view+manage, teacher view).
- Clash detection in the DB: exclusion constraints `timetable_entries_section_no_overlap` + `timetable_entries_teacher_no_overlap` (gist: tenant+section/staff+weekday equal, minute-range overlap; back-to-back OK, breaks occupy section time). Service maps violations to 409 naming section/teacher/period-number clash.
- Module `apps/api/app/modules/timetable/` (`office.py`, `parent.py`), registered in REGISTRY + parent mount in `app/main.py`; `MODULE_AREAS` + teacher seed (`timetable.view`) in `app/core/permissions.py`. OpenAPI re-exported (`packages/api-client/openapi.json`; platform schema unchanged). TS client regen is a frontend-step item (diary precedent).
- Endpoints (module+flag gated): `GET /api/v1/timetable` (timetable.view, branch scope, filters section_id/staff_id/weekday, week order), `GET /api/v1/timetable/section/{id}` (section week + class/branch names = grid/print payload), `GET /api/v1/timetable/{id}`, `POST` 201 / `PUT /{id}` / `DELETE /{id}` 204 (timetable.manage, branch scope; out-of-scope ids 404), `GET /api/v1/timetable/me` + `/me/today` (timetable.view + own active staff link, else 403; today on school timezone), `GET /api/v1/parent/children/{student_id}/timetable` (MyChild + current-session section, no-store, teacher name shown, no staff id).
- Write rules: subject must be in `class_subjects` (422), teacher active staff of the section's branch (422; invisible staff 404). Update replaces the whole entry and may move section/day/period; both old and new branch must be in manage scope. Teacher with view lists the whole in-scope timetable (shared schedule, unlike diary's taught-sections narrowing).
- Tests: `tests/test_timetable.py` 7 passed (flag/module gating, CRUD+break+validation, section/teacher/period clashes + back-to-back + update-into-clash, branch scope + permissions, teacher my week/today, parent linked/unlinked, cross-tenant). Related: tenant-isolation (timetable_entries in leak list + seeded row), roles, modules/flags, openapi, diary, guards — 78 passed together. Ruff check+format clean; mypy clean on touched files (4 pre-existing errors in untouched `tests/test_monitoring.py`/`test_platform.py` on this venv).
- Notes for frontend: entry fields id/section+class+branch names/weekday/period_no/start_time/end_time/subject+staff id+name/room/is_break/label; times serialize `HH:MM:SS`. Web `MODULE_KEYS` still needs `timetable`. Pilot enable = module on + flag pilot for one school.
- Known gaps/decisions for owner: no room double-booking rule (room is free text), one timetable for all sessions (sections aren't session-scoped, teaching-assignments precedent), breaks per section (no school-wide break template), teacher view sees other sections' entries in branch scope.

## Frontend (2026-12-27)

- Verdict: done, not pushed/merged/deployed. Web only; TS client regenerated
  (`packages/api-client/src/schema.d.ts`, check clean). `timetable` added to
  every web MODULE_KEYS (tenant-map, platform schemas, mocks) + `module.timetable`
  / `sch.area.timetable` strings, so the Super Admin console can switch it.
- Routes (all 404 unless module `timetable` + flag `timetable` on):
  `/admin/timetable` (office: section picker, weekly grid Mon–Sat + Sunday
  when used, today column marked; phones get day chips + that day's list),
  `/admin/timetable/print?section=` (browser print, one A4-landscape sheet,
  school name/logo/colours, `.timetable-sheet` in globals.css),
  `/teacher/timetable` + `/admin/my-timetable` (today first on the school
  clock, then the week grid/day groups), `/parent/timetable` (linked child's
  section week, child switcher) + parent-home card (today's periods).
- Office build/edit/delete: Add/Edit links in grid cells and day rows open a
  form panel above the grid (`?add=day-period` / `?edit=id`); subject picker
  is the class's subjects only, teacher picker active staff of the section's
  branch, break toggle (label, no subject/teacher), room, day/period/times
  with suggested next-slot times; delete is two-tap confirm in the edit
  panel. Writes are server actions (POST/PUT/DELETE); a 409 clash returns a
  plain-words alert naming section/teacher/period-number clash and the form
  keeps what was typed (verified live). View-only logins read the grid;
  pickers degrade with a message without `academics.view`/`staff.view`.
- Nav gated module+flag+permission: admin (manage→office grid, view→my
  timetable), teacher (view), parent portal menu + PWA bottom bar (clock
  icon, short label). Strings all in `messages/en.ts` (`tt.*`, `nav.timetable`);
  theme tokens only (school five colours), 44px targets, loading skeletons,
  empty/error/no-access/not-linked states.
- Tests: `lib/timetable/rules.test.ts` 18 new (flag gate, weekday/time
  display, grid shaping, schema/body incl. break, clash wording, menu links)
  + nav/tenant-map cases; full web suite 55 files / 403 passed, `tsc
  --noEmit` clean, eslint clean (full), api-client check clean.
- Screenshots (local stack, al-noor pilot toggled on then restored off, 42
  demo periods for Grade 5-A left in local DB, temp teacher relinked then
  removed; local API on :8000 restarted onto current code):
  `~/workspace/AR-LMS-v2-screenshots/phase2-timetable/` 01–10 + print PDF
  (1 page A4 landscape verified). No side scroll at 360px on any screen;
  flag-off rechecked after restore (no nav link, routes not-found, API 403).
- Notes/gaps: teacher screen needs `timetable.view` + own active staff link
  (403 → not-linked card); office pickers need the `students` module lists.
  Parent bottom bar can reach 7 tabs with announcements+diary+timetable on
  (pwa-mobile to eyeball). No e2e spec yet (QA step).
  Next: pwa-mobile → security → qa → owner.

## PWA/mobile (2026-12-27)

- Verdict: PASS with three small layout fixes; not pushed/merged/deployed.
  Checked live at 360px on the local stack with announcements + diary +
  timetable + parent_pwa all toggled on for al-noor, then restored exactly
  (modules attendance/fees/students, flags dashboard_v2/parent_portal;
  temp Sunday entry created and deleted, 42 demo periods untouched).
- 360px, no page side-scroll anywhere (scrollWidth = 360): office day list
  + edit form (fields single-column, day/period/start/end 2-col, 16px text),
  parent week + home card, print page (sheet scrolls inside its wrapper).
  Teacher week/today is the same day-group shape (frontend shot 06 + code;
  no staff-linked teacher login locally). Grid stays `hidden md:block`;
  at md+ it scrolls inside its own container, never the page.
- Fix 1 (7-tab parent bottom nav, measured): tabs are ~51px at 360px, so
  "Attendance" (55px) and "Timetable" (48px) truncated and the 52px active
  pill overflowed its tab. Bottom bar now uses short label "Present" for
  attendance (`nav.attendanceShort`, full label kept as aria-label/sidebar/
  pill row, diary precedent), and at >6 tabs drops link side padding and
  narrows the pill to 44px — all seven labels whole, tab 51×57px, safe-area
  + main bottom padding unchanged (`components/nav-links.tsx`,
  `app/(parent)/layout.tsx`, `messages/en.ts`).
- Fix 2 (office day chips): with Sunday used, seven 44px chips wrapped to
  a lone second-row chip. Seven chips now use a 4+3 grid (78×44px each);
  six or fewer keep the pill row (`components/timetable/bits.tsx`).
- Tap targets: chips, Edit/Add links (full-width × 44px), Show/Print,
  section/child switchers, fields, Save/Delete, See-all and bottom-nav
  tabs all ≥44px; only the break checkbox glyph is 20px inside its
  full-width 44px label. Print unaffected: no print class touched, PDF
  re-rendered 1 page A4 landscape. Offline shell untouched (no sw.js/
  manifest change in the slice; timetable routes stay network-only).
- Tests: vitest timetable/nav/parent-pwa 3 files / 39 passed, `tsc
  --noEmit` clean, eslint clean on touched files. Screenshots
  `~/workspace/AR-LMS-v2-screenshots/phase2-timetable/` 11–15 (7-tab bar,
  office day, edit form, parent home, Sunday chips).
- Next: security → qa → owner. QA: eyeball the 7-tab bar + Sunday chips
  in the e2e spec; owner may rename the "Present" short label.

## Security (2026-12-27)

- Verdict: **PASS** — no critical/high/medium; QA may proceed. Review only,
  no code edits, no push/merge/deploy, Neon untouched. Reviewed 1eae4c3 +
  8256751 + 35f8e74 against RULES R1/R2/R3/R5/R9.
- Tenant isolation: composite PK/FKs (section/subject/staff), RLS
  enable+force USING+WITH CHECK via `tenant_table()`, in leak test with
  seeded row; cross-tenant entry/section/subject/staff ids 404 (RLS +
  composite FK backstop). Joins rely on joined tables' RLS — sound.
- Branch/permissions: view list/section/get and manage create/update/
  delete scope-checked (update: old + new branch); out-of-scope 404, no
  existence leak; subject in `class_subjects` (422), teacher active staff
  of section's branch (invisible/out-of-scope staff 404). Teacher/
  accountant/parent writes 403 in tests.
- Parent: module + `parent_portal` + `timetable` flag, `MyChild` link
  re-read per request, current-session enrolled section only (unique
  student+session, one current session), no-store; teacher name/room
  shown, no staff/section/student ids. Teacher `/me`(+`/today`): view +
  own active staff link only, else 403.
- Clash/integrity: DB exclusion constraints (section + teacher, tenant-
  scoped, half-open minutes; API `LocalTime` truncates to minutes so
  ranges exact) + unique period slot; 409 names only clash type, no
  cross-branch oracle. Break shape and weekday/period/time/room/label
  bounds checked in API and DB.
- Migration 0035: additive, flag seeded `off`, `fss_app` grants SELECT/
  INSERT/column-UPDATE (no tenant_id/id/audit)/DELETE, audit stamp +
  audit_log triggers (delete keeps before image; no `app.user_id` = no
  write). Downgrade drops table; flag/permission rows stay unused.
- Gating/print: office API module+flag, parent adds `parent_portal`; web
  routes 404/nav hidden unless module+flag; server actions rely on API
  authz. Print needs view + in-scope section; staff names/rooms, no ids;
  React escaping, no HTML sinks in diff.
- Low (owner decision, noted in Backend): `timetable.view` — seeded to
  every teacher — reads whole in-scope branch timetable (list/section/
  print) incl. `staff_id`+names, not only own periods. Accept as shared
  schedule or narrow diary-style before pilot.
- Info: backfill gives principal view+manage / teacher view even if those
  system roles were edited down (custom roles: nothing) — check roles
  before pilot; module+flag off mitigates. `/me` ignores view branch
  scope (own record only). Room/label free text reaches parents/print —
  no internal notes. Manage-without-view: office UI passes, section API
  403s (fail-closed). List unpaginated (bounded sections × 7 × 20).

## QA (2026-12-27, head 275a4e2)

- Verdict: **READY FOR OWNER** — no QA bugs in the app; not pushed/merged/
  deployed; Neon untouched (local portable Postgres 5433 via
  `.env.local-test` only).
- API: relevant timetable/isolation/roles/modules/openapi/diary **65
  passed**; full API suite **496 passed** in one clean run (14m36s).
- Web: vitest **55 files / 403 passed**, `tsc --noEmit` clean, eslint clean
  (full), api-client check clean. Ruff check+format clean; mypy shows only
  the 4 pre-existing errors in untouched `tests/test_monitoring.py` /
  `test_platform.py` (backend-noted).
- New e2e `e2e-api/50-timetable-api.spec.ts`: **8 passed** (production
  build, 360px) — flag off (office/teacher/parent APIs 403, no token 401,
  no Timetable link, admin/print/teacher/parent routes 404) → pilot on
  al-noor (module + flag) → office builds today's lesson + Sunday break
  through the form (7 day chips 4+3, each ≥44px), edits the room (same id),
  deletes the break (two-tap) → section/teacher/period-number clashes each
  refused in plain words, form keeps what was typed, nothing saved (API
  409 too) → teacher today + week (own entries only, write 403) → parent
  per-child weeks (own section only, home card, teacher name, no `staff_id`,
  office list/write 403) → view-only `timetable.view` reads office + print,
  no add/edit UI, POST/DELETE 403, print PDF 1 page A4 landscape → mobile
  7-tab parent bottom bar (announcements+diary+timetable+parent_pwa on):
  Home/Present/Fees/Notices/Diary/Timetable/More whole, tabs ≥44px, no side
  scroll, Timetable tab reaches the week → flag off again. Run:
  `QA_PSQL=<psql cmd> pnpm e2e:api e2e-api/50-timetable-api.spec.ts` (needs
  `PLAYWRIGHT_BROWSERS_PATH=~/workspace/tools/ms-playwright` here).
- Spec-side fixes only (2): delete closes the edit panel with no "Saved."
  text; the QA lesson sits at period 9 — a first probe at period 19 made
  the print grid 19 rows and paginated to 2 A4 pages (empty rows 10–18).
  Print is verified 1 page for a realistic 1–9 period week; scaling very
  high period numbers onto one sheet is a frontend/owner call if wanted.
- Flag/module state verified before and after: `timetable`/`daily_diary`/
  `announcements`/`parent_pwa` stage `off`, 0 pilots, al-noor modules on =
  attendance/fees/students (exact initial state). QA entries/users/role
  deleted, staff link restored, 42 demo periods intact.
- Not tested: real phone/PWA install, real printer, production deploy.
- Next: owner (merge/pilot decisions his; security low — teacher view sees
  whole branch timetable — and the "Present" short label noted above).

## Release (2026-12-27, develop)
- QA READY `803a7f6` fast-forward merged into `develop`; snapshot-pushed to
  GitHub AR-LMS-v2 `develop` `b8af28e` (53 files, excl. untracked
  `apps/web/AGENTS.md` + PNG screenshots). `main`/source untouched.
- Neon 0035 applied before deploy (offline-generated SQL over HTTPS, guarded
  0034 → 0035, one transaction): `timetable_entries` RLS forced +
  tenant_isolation, audit triggers, section/teacher exclusion constraints,
  fss_app SELECT/INSERT/column-UPDATE/DELETE, role backfill verified both
  live schools, `timetable` off, 0 pilots, no module row anywhere, 0 entries.
- Live: API `/` `/health` `/health/db` 200; `/api/v1/timetable` unauth 401
  (was 404); school login (test-school) + Super Admin login 200, no
  Timetable link on the school login page.
- Next: owner pilot decision only (security low above). Screenshots
  `~/workspace/AR-LMS-v2-screenshots/phase2-timetable/` 01-15.
