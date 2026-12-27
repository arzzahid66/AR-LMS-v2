# Handoff: Phase 2 daily diary

- **Milestone:** Phase 2
- **Branch:** `feature/phase2-daily-diary` (from `develop` ec30e4a)
- **Feature flag:** module `diary` + flag `daily_diary` (both off; pilot-first)
- **Goal (one line):** teacher writes one homework entry per section+subject+day; parents read their child's section diary.
- **Scope / out of scope:** backend slice only here; frontend/PWA/security/QA follow. No delete, no attachments, no notifications in v1.
- **Status:** backend ☑ · frontend ☑ · pwa-mobile ☑ · security ☑ · qa ☑ · owner ☐

## Backend (2026-12-27)

- Verdict: done, not pushed/merged/deployed; Neon untouched (migration applied only to local portable Postgres 5433).
- Migration `0034_diary_entries` (additive, downgrade→upgrade verified locally): `diary_entries` tenant_id, composite PK/FKs to sections/subjects/staff, RLS enable+force, audit cols+triggers, unique (tenant, section, subject, entry_date), checks homework 1–2000 / note ≤1000 / due_date ≥ entry_date; grants SELECT/INSERT/UPDATE(homework,note,due_date), no DELETE. Flag `daily_diary` seeded `off`. Permission format CHECK widened for `diary.write`; existing schools' system roles backfilled (admin/principal view+manage+write, teacher view+write).
- Module `apps/api/app/modules/diary/` (`office.py`, `parent.py`), registered in REGISTRY + parent mount in `app/main.py`; `MODULE_AREAS` + teacher seed in `app/core/permissions.py`. OpenAPI re-exported (`packages/api-client/openapi.json`).
- Endpoints (module+flag gated): `GET /api/v1/diary` (diary.view, branch scope, filters section/subject/date range, paged), `GET /api/v1/diary/{id}`, `PUT /api/v1/diary` upsert, `GET /api/v1/parent/children/{student_id}/diary` (MyChild + current-session section, no-store).
- Write rule: `diary.manage` in branch scope (office), else `diary.write` + active staff link + teaching assignment for that section+subject, or class teacher of the section (any subject). Out-of-scope = 404. A write-holding teacher without manage lists only sections they teach.
- Edit window: entry day + next day in school timezone (`tenants.timezone`); older = 409 locked (office too), future date = 422. Upsert edits the same row; author kept, `updated_by` is the editor. No delete endpoint.
- Tests: `tests/test_diary.py` 6 passed (flag/module gating, assigned/unassigned/class-teacher, duplicate-date upsert same id, office branch scope, parent linked/unlinked, edit window, cross-tenant). Related: tenant-isolation (diary_entries in leak list + seeded row), roles, modules/flags, openapi, announcements — 59 passed, 1 roles-matrix fix (enable `diary` module in that test), re-run of the 2 touched tests passed. Ruff check+format clean, mypy clean on diary/permissions/main.
- Notes for frontend: entry fields id/section+class+branch names/subject/entry_date/homework/note/due_date/author_name/editable; `editable=false` means locked. Web `MODULE_KEYS` (`apps/web/lib/platform/schemas.ts`) still needs `diary` in the frontend step. Pilot enable = module on + flag pilot for one school.
- Known gaps: no delete/undo, no per-student diary, class teacher may write any subject of own section (decision, flag if owner wants subject-only).

## Frontend (2026-12-27)

- Verdict: done, not pushed/merged/deployed. Web only; API client regenerated
  (`openapi-typescript` on the committed `openapi.json`; platform schema also
  refreshed a stale 429→503 description). `diary` added to every web
  `MODULE_KEYS`/`ModuleKey` (tenant-map, platform schemas, mocks, nav) so the
  Super Admin console can switch the module on; role screens label
  `diary.view/manage/write`.
- Routes (all 404 unless module `diary` + flag `daily_diary` on):
  `/teacher/diary` and `/admin/my-diary` (teacher day: own teaching slots +
  class-teacher section × class subjects, date picker default today
  Asia/Karachi, Today/Yesterday chips, homework+note+due date per slot,
  editable today/yesterday, locked/future states), `/admin/diary` (office:
  section/subject/date filters, read all in scope, `diary.manage` gets
  write-an-entry + per-entry edit while `editable`), `/parent/diary`
  (linked child, grouped by day, child switcher, pager) + parent-home card.
- Nav gated module+flag+permission: admin (view→office, write/manage→my-diary),
  teacher (view or write), parent portal menu and PWA bottom bar (book icon;
  same menu feeds both, `parent_pwa` flag still controls the bar itself).
- Strings all in `messages/en.ts` (`diary.*`, `nav.diary`, `module.diary`);
  theme tokens only, 360px checked (no side scroll), loading skeletons,
  empty/error/no-access states on every screen. Save is one server action
  (`PUT /api/v1/diary` upsert) shared by teacher/office forms.
- Tests: `lib/diary/rules.test.ts` 16 new (flag gate, Karachi today, edit
  window, schema/body, error keys, teacher slots, grouping, menu/filter
  links) + nav/tenant-map cases; full web unit suite 54 files / 384 passed,
  `tsc --noEmit` clean, eslint clean on touched files.
- Screenshots (local stack, al-noor pilot toggled on then restored off,
  demo entries left in local DB, temp teacher relinked then restored/disabled):
  `~/workspace/AR-LMS-v2-screenshots/phase2-daily-diary/` 01–07 (teacher,
  office, parent; desktop + 360px, parent home card).
- Notes/gaps: teacher slots need `students` module lists
  (`teaching-assignments/me`, classes, subjects) — with `students` off the
  teacher screen shows the not-linked/no-picker message; office filters
  degrade to date-only without `academics.view`. No e2e spec yet (QA step).
  Next: pwa-mobile → security → qa → owner.

## PWA/mobile (2026-12-27)

- Verdict: PASS with two small layout fixes (below); not pushed/merged/deployed.
- 360px (frontend screenshots 02/04/05/06 + code): teacher, office and parent
  diary and the parent-home card are single-column, no side scroll; shells cap
  at `max-w-2xl`/`max-w-md` with `[overflow-wrap:anywhere]`, card headers and
  due/locked pills wrap, filter/picker grids collapse to one column, date and
  select fields are full-width. Long homework/note text wraps (`pre-wrap`).
- Tap targets: fields, Show/Clear/Save/See-all, pager, child switcher and the
  office write/edit `<summary>` are all ≥44px (`min-h-11`, 16px field text, no
  iOS zoom). Fix 1: teacher Today/Yesterday chips were `size="sm"` (36px) —
  now the default 44px button height (`components/diary/teacher.tsx`).
- Parent bottom nav: diary is the 6th possible section (Home, Attendance,
  Fees, Announcements, Diary, More) = 60px per tab at 360px, `min-h-14`,
  safe-area padding and main-content bottom padding unchanged, child param
  still carried, book icon present. Fix 2: at six tabs "Announcements"/
  "Daily diary" would clip — bottom bar now uses short labels
  (`nav.announcementsShort` "Notices", `nav.diaryShort` "Diary"; full label
  kept as `aria-label` and in sidebar/top nav) and 10px labels when >5 tabs
  (`components/nav-links.tsx`, `components/app-shell.tsx`,
  `app/(parent)/layout.tsx`, `messages/en.ts`).
- Offline shell: no diary data cached. The diary diff touches no
  `public/sw.js`, manifest, icon or install code. `/parent/diary` is a parent
  navigation: network-first, branded `/offline` page only on network failure,
  response never stored; diary RSC/API requests are outside the shell
  allowlist (`/_next/static/*`, own manifest/icons) so they stay network-only.
  Diary reads are also `no-store` server-side. Install card, manifest
  (`display: standalone`, 192/512/maskable icons) and viewport untouched.
- Tests: `tsc --noEmit` clean, eslint clean on touched files, vitest
  diary/nav/sw/pwa 4 files / 59 passed. No live re-shoot: fixes are
  class/label only; QA should eyeball the 6-tab bar with announcements +
  diary both on at 360px.
- Next: security → qa → owner.

## Backend security-fix (2026-12-27, SEND BACK)

- Verdict: fixed, not pushed/merged/deployed; Neon untouched (tests on local
  portable Postgres 5433 via `.env.local-test`).
- Finding (teacher write ignored branch grant): `upsert_diary_entry` now gates
  the teacher path on `branch_in_scope(access, WRITE, section.branch_id)`
  instead of `access.has(WRITE)`; assignment/class-teacher check unchanged,
  out-of-branch still 404 (no existence leak).
- Low 1: subject must be in `class_subjects` for the section's class, else
  422 "subject is not taught in this class" (teaching.py pattern), checked
  after authz so out-of-scope callers still get 404. Applies to office and
  class teacher too.
- Low 2: parent payload drops `author_staff_id`. Shared fields moved to
  `DiaryEntry`; `DiaryOut(DiaryEntry)` adds `author_staff_id` (office only);
  new `ParentDiaryEntry`/`ParentDiaryPage` in `diary/parent.py`; `run_page`
  is generic over item/page models. Web `DiaryEntry` type now aliases
  `ParentDiaryEntry` (shared fields only).
- OpenAPI changed: `openapi.json` re-exported + TS client regenerated
  (`ParentDiaryEntry` has no `author_staff_id`; `DiaryOut` keeps it).
- Tests: `tests/test_diary.py` 8 passed (2 new: branch-1-only teacher
  assigned branch 0 → 404, branch 1 → 200; untaught subject → 422 for office
  + class teacher; parent item asserted without `author_staff_id`).
  `test_openapi.py` 5 passed. Ruff check (whole api) + format clean; mypy
  clean on diary + test_diary (full mypy: 4 pre-existing errors in untouched
  `tests/test_monitoring.py`/`tests/test_platform.py`); web `tsc --noEmit`
  clean.
- Next: security re-review → qa → owner.

## Security re-review (2026-12-27, fix e9db5d5)

- Verdict: **PASS** — medium + both lows fixed, no regression found; no new
  critical/high/medium. QA may proceed. No code edits, no push/merge/deploy;
  Neon untouched (tests on local portable Postgres 5433 via `.env.local-test`).
- Medium fixed (teacher write ignored branch grant): teacher path in
  `upsert_diary_entry` now requires
  `branch_in_scope(access, WRITE, section.branch_id)` (global grant = all
  branches, branch grant = that branch only, no grant = empty scope = deny)
  on top of active-staff + assignment/class-teacher checks; out-of-branch
  still 404, no existence leak. Office `diary.manage` branch scope unchanged.
  Regression test: branch-1-only teacher assigned in both branches → 404 in
  branch 0, 200 in branch 1.
- Low 1 fixed (untaught subject): `class_subjects` check for the section's
  class, 422 "subject is not taught in this class", placed after authz so
  out-of-scope callers still get 404 first; applies to office and class
  teacher. Test covers office + class teacher 422, taught subject 200.
- Low 2 fixed (parent payload): `ParentDiaryEntry`/`ParentDiaryPage` carry
  only the shared `DiaryEntry` fields; `author_staff_id` stays on office
  `DiaryOut` only. `_SELECT` still fetches it internally, but the parent
  model drops it on serialization (test asserts key absent, `author_name`
  kept). OpenAPI + TS client regenerated and verified: `ParentDiaryEntry`
  has no `author_staff_id`, `DiaryOut` keeps it; web `DiaryEntry` type
  aliases the shared-fields schema.
- No regression: `run_page` generic over item/page models, office list/get/
  upsert and parent list otherwise untouched; flag/module gating, edit
  window, cross-tenant and parent linked-child scoping unchanged.
- Tests re-run by security: `test_diary.py` + `test_openapi.py` **13 passed**;
  ruff check + format clean on diary + test_diary; mypy clean on diary
  module; web `tsc --noEmit` clean. Tree clean except untracked
  `apps/web/AGENTS.md` (left alone).
- Next: qa → owner.

## QA (2026-12-27, head 1e16f84)

- Verdict: **READY FOR OWNER** — no QA bugs in the app; not pushed/merged/deployed;
  Neon untouched (local portable Postgres 5433 via `.env.local-test` only).
- API: relevant diary/isolation/roles/modules/openapi/announcements **62 passed**;
  full API suite **489 passed** in one clean run (15m07s under load; a Sentry test's
  fake `example.invalid` DSN raised an egress approval card — no data sent).
- Web: vitest **54 files / 384 passed**, `tsc --noEmit` clean, eslint clean (full),
  api-client check clean.
- New e2e `e2e-api/49-diary-api.spec.ts`: **6 passed** (production build, 360px) —
  flag off (office/teacher/parent APIs 403, no token 401, no Daily diary link,
  admin/teacher/parent routes 404) → pilot on al-noor (module + flag) → class
  teacher writes today's homework in a free subject slot through the form, saving
  again edits the same entry (same id), out-of-scope section 404 / future 422 /
  locked day 409 at the API → office sees it and writes an entry for the sibling's
  section through the form (section filter isolates it) → parent per-child lists
  (own section only, no `author_staff_id` in payload, office list/write 403) +
  home card + diary page per child → view-only `diary.view` role reads, no
  write/edit UI, PUT 403 → flag off again. Run: `QA_PSQL=<psql cmd> pnpm e2e:api
  e2e-api/49-diary-api.spec.ts` (needs `PLAYWRIGHT_BROWSERS_PATH=~/workspace/tools/ms-playwright`
  here; restart a stale API first — the 14:10 API predated the security fix and
  still served `author_staff_id` to parents until restarted on HEAD).
- Live UI verify + screenshots refreshed `~/workspace/AR-LMS-v2-screenshots/phase2-daily-diary/`
  01–07 (teacher/office/parent, desktop + 360px, parent home card; pilot toggled
  on then restored off; temp teacher relinked then restored/deleted). No side
  scroll at 360px on any screen; Today chip 44px; with announcements + diary +
  parent_pwa all on, the 6-tab parent bottom bar reads Home / Attendance / Fees /
  Notices / Diary / More unclipped at 360px (PWA step's open check, now closed).
- Flag/module state verified before and after: `daily_diary` stage `off`, 0 pilots,
  al-noor `diary` module off; announcements/parent_pwa also restored off. Test data
  cleaned (QA entries/users/role deleted, staff link restored, 6 demo entries intact).
- Not tested: real phone/PWA install, Urdu-script homework, production deploy.
- Next: owner (merge/pilot decisions his; class-teacher-any-subject decision noted
  in Backend).

## Release (2026-12-27, develop)
- QA READY `459ad05` fast-forward merged into `develop`; snapshot-pushed to
  GitHub AR-LMS-v2 `develop` `2583970` (52 files, excl. untracked
  `apps/web/AGENTS.md` + PNG screenshots). `main`/source untouched.
- Neon 0034 applied before deploy (guarded 0033 → 0034, one transaction):
  `diary_entries` RLS forced + tenant_isolation, audit triggers, fss_app
  SELECT/INSERT/column-UPDATE only, role backfill verified both live schools,
  `daily_diary` off, 0 pilots, `diary` module not enabled anywhere, 0 entries.
- Live: API `/` `/health` `/health/db` 200; `/api/v1/diary` unauth 401;
  `/api/v1/tenant` has no diary module/flag; web + Super Admin logins 200.
- Next: owner pilot decision only. Screenshots
  `~/workspace/AR-LMS-v2-screenshots/phase2-daily-diary/` 01-07.
