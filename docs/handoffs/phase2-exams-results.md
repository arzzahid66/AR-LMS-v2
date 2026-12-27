# Handoff: Phase 2 exams & result cards

- **Milestone:** Phase 2
- **Branch:** `feature/phase2-exams-results` (from `develop`)
- **Feature flag:** module `exams` + flag `exams_results` (both off; pilot-first)
- **Goal (one line):** office builds an exam date sheet, subject teachers enter marks, publishing locks edits and lets parents see result cards + roll slips.
- **Scope / out of scope:** backend slice only here; frontend/PWA/security/QA follow. No remarks/grades moderation, no cumulative multi-exam report, no notifications, no PDF rendering in v1 (print data endpoints only).
- **Status:** backend ☑ · frontend ☑ · pwa-mobile ☑ · security ☑ (re-check PASS 5327d28) · qa ☑ (READY FOR OWNER) · owner ☐

## Backend (2026-12-27)

- Verdict: done, not pushed/merged/deployed; Neon untouched (migration applied only to local portable Postgres 5433 via `.env.local-test`, downgrade→upgrade verified).
- Migration `0036_exams_results` (additive): `exams` (session, name unique per session, publish state + `published_at`, `position_enabled`), `exam_grade_bands` (per exam, min% → label, unique min/label), `exam_papers` (exam+section+subject unique, date, start/end, total/pass marks numeric), `exam_marks` (paper+enrollment unique, student, obtained nullable, absent clears obtained by CHECK, `entered_by_staff_id`). All tenant_id, composite PK/FKs, RLS enable+force, audit cols+triggers (incl. audit_log), column-scoped UPDATE grants, DELETE for unpublished cleanup. Flag `exams_results` seeded `off`; permission format CHECK widened for `exams.marks`; system roles backfilled (admin/principal view+manage+marks, teacher view+marks).
- Module `apps/api/app/modules/exams/` (`office.py`, `parent.py`), registered in REGISTRY + parent mount in `app/main.py`; `MODULE_AREAS`, `exams.marks` extra permission + teacher seed in `app/core/permissions.py`. OpenAPI re-exported (`packages/api-client/openapi.json`); TS client regen is a frontend-step item (diary precedent). No cross-module imports.
- Endpoints (module+flag gated): `GET/POST /api/v1/exams`, `GET/PUT/DELETE /exams/{id}`, `PUT /exams/{id}/grade-bands`, `POST /exams/{id}/publish|unpublish` (exam setup = `exams.manage` all-branches; publish needs ≥1 paper, re-publish is a no-op), `GET/POST /exams/{id}/papers`, `GET/PUT/DELETE /exams/{id}/papers/{paper_id}` (manage, branch scope; subject must be in `class_subjects` 422, date inside session 422, duplicate 409), `GET/PUT /exams/{id}/papers/{paper_id}/marks` (roster sheet + bulk upsert ≤500, all-or-nothing), `GET /exams/{id}/sections/{section_id}/results`, `GET /exams/{id}/students/{student_id}/result-card|roll-slip` (print data, unpublished = office preview), `GET /api/v1/parent/children/{student_id}/exams` + `.../exams/{exam_id}/result-card|roll-slip` (MyChild, published only — unpublished is 404, no-store, no staff ids).
- Rules: published locks exam/bands/papers/marks edits + deletes with 409 (unpublish to edit). Marks write = `exams.manage` in branch, else `exams.marks` + active staff + exact teaching assignment for that section+subject (class teacher alone cannot enter marks; out-of-scope = 404). Obtained ≤ total (422), absent clears obtained, enrollment must be enrolled in the paper's section for the exam session (422). Paper section/subject locked once marks exist; total cannot drop below entered marks; exam session locked once papers exist.
- Results computed on read: subject/total obtained, percentage (2dp), grade from bands (default A+90/A80/B70/C60/D50/F0; lowest band must be 0), subject pass vs pass marks, position standard competition ranking (1,2,2,4) or null when `position_enabled=false`. Absent = 0 obtained, no subject grade, failed; not-entered = 0 + `marks_complete=false`, `all_passed=null`. Teacher result reads narrow to taught/class-teacher sections; view-only reads branch scope; marks sheet needs manage or assigned marks (view alone cannot see marks).
- Tests: `tests/test_exams.py` 7 passed (flag/module gating, exam CRUD+bands+publish lock+delete cascade, paper validation/branch/teacher narrowing, marks rules incl. absent-clears + all-or-nothing, results/positions/tie/absent/incomplete/custom bands/positions-off, parent published-only + unpublish hides, cross-tenant). Related: tenant-isolation (4 new tables in leak list + seeded rows), roles, modules/flags, openapi, guards, diary, timetable — 84 passed, 1 guards failure (S608 noqa, forbidden) fixed and re-run guards+exams 20 passed. Ruff check + format clean (whole api); mypy clean on touched files.
- Notes for frontend: marks/total/pass/percentage are JSON numbers (half marks OK); times `HH:MM:SS`; web `MODULE_KEYS` still needs `exams` + TS client regen. Pilot enable = module on + flag pilot for one school. Roll slip/result card are data only — print layout is frontend.
- Known gaps/decisions for owner: exam setup needs all-branches manage (branch principal manages papers/marks/results only); one paper per section+subject per exam (no split theory/practical papers); positions rank incomplete students by obtained-so-far (flagged `marks_complete=false`); parent roll slip also published-only per spec, so it cannot be issued before the exam from the parent portal.

## Frontend (2026-12-27)

- Verdict: done, not pushed/merged/deployed; Neon untouched. Module `exams`
  added to web `MODULE_KEYS` (tenant-map + platform schemas + mocks/nav),
  TS client regenerated from the backend OpenAPI (`schema.d.ts`, check clean).
- Gating: flag `exams_results` + module `exams` (`lib/exams/flags.ts`, diary/
  timetable pattern) — off = no menu entry anywhere, routes not-found, API
  403 (verified live after restore; dev renders the same empty shell as
  timetable flag-off). Nav: admin (view/manage → `/admin/exams`, marks-only →
  `/admin/my-exams`), teacher (`/teacher/exams`), parent menu + PWA bottom
  bar ("Results", document-check icon) + home card (latest published result).
  Eight bottom tabs = 45px each at 360px: labels drop to 9px and the active
  pill narrows at >7 tabs so "Timetable"/"Results" stay whole (measured).
- Office `/admin/exams`: list + create panel (name, session picker pre-set to
  current, position toggle, grade-bands editor pre-filled A+90…F0, add/remove
  rows, plain-words band validation). Exam detail: status pill, bands line,
  publish/unpublish (two-tap confirm + hint), locked banner when published,
  edit exam + delete (unpublished, confirm), date sheet papers (add/edit/
  delete: section → class subjects only, date, start/end, total/pass marks),
  section results table (position/roll/student/total/%/grade/pass-fail +
  per-student print links). Exam setup UI only for school-wide manage
  (`exams.manage` + all branches); branch manage gets papers/marks/results
  with a plain-words note; view-only reads.
- Marks sheet (office + teacher, same component): full roster, obtained or
  absent per student, entered count, one bulk save; a mark outside 0–total
  refuses the whole save in plain words before sending (API re-checks);
  published = locked read-only. Teacher exam page shows only their papers
  (API-narrowed) plus results for taught/class-teacher sections (merged from
  teaching-assignments/me). Writes are server actions; 409 locked/duplicate
  and 422 refusals map to plain words, forms keep typed values.
- Print: result card + roll slip as one A4 portrait sheet each in school
  colours (`.exam-sheet` in globals.css, exact colour printing, logo/name,
  subject table, total/%/grade/position, bands, signature lines; preview
  banner hidden on paper). Office preview before publish; parent print
  published-only. Both PDFs verified 1 page.
- Parent `/parent/exams`: published list with headline result per child
  (child switcher), detail with subject rows + print links, empty state
  before any publish. Strings all in `messages/en.ts` (`ex.*`, `nav.exams`);
  theme tokens only, 44px targets, loading skeletons, empty/error/no-access
  states, tables scroll inside their box at 360px (no page side-scroll,
  measured on every screen).
- Tests: `lib/exams/rules.test.ts` 16 new (bands, exam/paper schemas+bodies,
  marks bulk/absent/over-total, refusal wording, menu/setup gates) + nav/
  tenant-map cases; full web suite 56 files / 420 passed, `tsc --noEmit`
  clean, eslint clean (full), api-client check clean.
- Live check (local stack, al-noor pilot exams+timetable+diary+announcements
  +parent_pwa toggled on then restored exactly off, seeded First Term exam/
  4 papers/marks + temp teacher created then deleted, stale API restarted
  onto current code): UI flow create exam → add paper → over-total refusal →
  bulk marks → publish lock → parent sees it, all PASS; flag off rechecked
  (no nav, API 403). Screenshots `~/workspace/AR-LMS-v2-screenshots/
  phase2-exams-results/` 01–16 + 2 print PDFs. No e2e spec yet (QA step).
- Notes/gaps: seed class teacher has no teaching assignments, so teacher
  shot 09 shows the empty date sheet (results picker still offers their
  section); office pickers need `academics.view`, session picker needs
  `sessions.view` (degrade with a message). Next: pwa-mobile → security → qa.

## PWA/mobile (2026-12-27)

- Verdict: PASS with one small layout fix; not pushed/merged/deployed;
  Neon untouched. Checked frontend screenshots 01-16 + print PDFs and code;
  no live re-shoot (pilot flags restored off and seed exam cleaned by the
  frontend step, so shots 06/16 predate the fix below).
- 360px: office detail (06) and marks sheet (07) single-column, no page
  side-scroll; marks rows wrap (name/absent/input), absent label and input
  44px, 16px field text. Parent home/list/detail/print (13-16): summary
  2-col grid, subject cards wrap, print buttons wrap, child switcher and
  cards >=44px. Results/print tables scroll inside their own box
  (`overflow-x-auto`, min-w 560/520px, print drops min-width, A4 PDFs
  already verified 1 page).
- Fix: at 360px the results and result-card tables broke words mid-cell
  ("POSITI ON", "83.5 %", "OBTAINE D", "Mathematic s" in shots 06/16).
  Headers/cells are now `whitespace-nowrap` (student-name cell still wraps,
  min-w-36) so the sideways scroll shows whole words/numbers
  (`components/exams/bits.tsx`, `components/exams/print.tsx`).
- Bottom nav: 8 tabs = 45px each at 360px, `min-h-14`, 9px labels,
  "Timetable"/"Results" whole, active pill narrowed, safe-area inset +
  main bottom padding unchanged (shots 13-16; the black "N" badge is the
  Next dev overlay, not app UI). Tap targets elsewhere: default buttons,
  fields, back/print links, checkbox labels all `min-h-11`; no `size="sm"`
  (36px) controls in exam screens.
- Offline/install: exams diff touches no `public/sw.js`, manifest, icon or
  install code. `/parent/exams*` navigations are network-first with the
  branded `/offline` page only on network failure, response never stored;
  result RSC/API/print data is outside the shell allowlist
  (`/_next/static/*`, own manifest/icons) so no result data is cached on
  the phone. Parent API answers are also `no-store` (backend section).
- Tests: vitest exams rules + nav + parent sw 46 passed; `tsc --noEmit`
  clean; eslint clean on touched files. Next: security -> qa.

## Security (2026-12-27)

- Verdict: **PASS** — no critical/high/medium; QA may proceed. Reports only, no code edits, no push/merge/deploy, Neon untouched. Reviewed ee2f0a1 + 2238c7b + a3fad50 against RULES R1/R2/R3/R5/R9.
- Tenant isolation: all 4 tables composite PK/FKs (session/exam/section/subject/paper/enrollment/student/staff), RLS enable+force USING+WITH CHECK via `tenant_table()`, seeded in leak test; joins rely on joined tables' RLS, cross-tenant ids 404. Column-scoped UPDATE grants (no tenant_id/id/audit), audit stamp + audit_log triggers; audit_log has no app privileges, so marks before/after history is append-only and unreadable via the API (R3).
- Permissions/branch: exam setup/publish/bands need all-branches `exams.manage` (branch manage 403); papers branch-scoped manage, old+new branch on update, subject in `class_subjects` + date in session (422). Marks read/write = manage in branch OR `exams.marks` + active staff + exact section+subject teaching assignment; class-teacher-only and view-only get 404 on the sheet. Teacher (marks, no manage) result/paper reads narrow to assigned/class-teacher sections; out-of-scope ids 404, no existence oracle.
- Parent: module `exams` + `parent_portal` + `exams_results` flags, `MyChild` link re-read per request, published-only (unpublished = missing = 404), enrolled section for the exam session, no-store, no staff ids/other students (own position + class size only). Office print data scope-checked per section/student; parent print via parent API. React escaping, no HTML sinks or web storage of results in the diff.
- Publish-lock races: every writer (exam/bands/papers/marks/publish/unpublish/delete) locks the exam row `FOR UPDATE` before the published check, so edits cannot race past a publish; paper total/section/subject changes serialize against marks entry the same way. Marks bulk ≤500, duplicate enrollments rejected, roster + obtained≤total validated before any write (all-or-nothing), absent clears obtained in service and DB CHECK.
- Grade/position integrity: computed on read in Decimal, bands unique with mandatory 0 band, competition ranking, absent=0/no grade, incomplete flagged (`marks_complete=false`, `all_passed=null`).
- Low: marks/total/pass/percent inputs accept >2 decimal places but columns are `numeric(*,2)`, so Postgres silently rounds (99.999 stored as 100.00) and two band mins rounding to one value (89.999/90.001) hit the unique constraint as an unhandled 500 (manage-global only, transaction rolls back). Add `decimal_places=2` before pilot; no privilege gain meanwhile.
- Low (owner decision): any `exams.view` holder reads unpublished branch results/print previews, and any reader (incl. branch teacher) lists/gets school-wide exam name/bands/total paper_count. Accept as office preview / shared exam setup, or narrow before pilot.
- Info: backfill grants admin/principal view+manage+marks, teacher view+marks even if system roles were edited down (custom roles: nothing) — check roles before pilot; module+flag off mitigates. Lists/results unpaginated (school-bounded; parent list recomputes the section per exam). Publishing incomplete marks allowed (position ranks obtained-so-far) — known gap above.
- Tests run: `test_exams.py` + `test_tenant_isolation.py` 25 passed (local portable Postgres via `.env.local-test`). Next: qa.

## Backend fix — decimal places (2026-12-27)

- Security low (rounding/500) fixed: `decimal_places=2` on the three Decimal
  input aliases in `exams/office.py` (`MarksValue` = obtained + pass marks,
  `TotalMarks`, `Percent` = grade-band `min_percent`), so any >2dp value is
  rejected 422 at validation instead of being silently rounded by the
  `numeric(*,2)` columns (99.999 → 100.00) or colliding band mins
  (89.999/90.001) into an unhandled unique-constraint 500. No schema/migration
  or OpenAPI change (`decimal_places` is not in the JSON schema; verified).
- Test: `test_more_than_two_decimal_places_rejected_not_rounded` in
  `tests/test_exams.py` — >2dp refused 422 with nothing saved for band create
  + replace (incl. the collision pair), paper total/pass create + update, and
  obtained marks; exactly-2dp values (89.99, 100.25/40.5, 90.25) accepted as
  sent. `test_exams.py` 8 passed, `test_openapi.py` 5 passed (local portable
  Postgres via `.env.local-test`); ruff check + format clean on touched files.
- Not pushed/merged/deployed; Neon untouched. Remaining security low is the
  owner-decision one (view-holder unpublished preview / school-wide exam
  listing) — unchanged. Next: qa.


## QA (2026-12-27, head 8a7a1d0)

- Verdict: **SEND BACK to fss-backend** — one bug (below); everything else passed. Tests/docs only, not pushed/merged/deployed; Neon untouched (local portable Postgres 5433 via `.env.local-test` only, stale API restarted onto HEAD first).
- Bug: a parent whose child sat **no papers** in a published exam (sibling in another section) gets **200** from direct `GET /parent/children/{id}/exams/{exam_id}/result-card` (roll-slip same path) with an empty-subject card, while the parent list correctly hides the exam. `_published_exam_section` (`app/modules/exams/parent.py`) checks published + enrolled but not the list's EXISTS-papers-for-the-child's-section condition, despite its docstring ("a published exam the child sat"). Fix: same papers check → 404, plus a backend test (same-parent sibling, other section). No other students' marks leak; exam name/session + empty card only.
- New e2e `e2e-api/51-exams-api.spec.ts`: **7 passed, 1 failed** (the bug, last test), production build at 360px — flag off (office/teacher/parent APIs 403, no token 401, no Exams link/card, admin/teacher/parent routes 404) → pilot on al-noor (module + flag; teaching assignment seeded for the temp teacher, restored after) → office creates exam (session pre-set, default bands) + two-paper date sheet through the forms, duplicate paper 409 → over-total mark refused in plain words, nothing saved → office bulk marks with one absent → teacher sees only the assigned paper (other sheet GET/PUT 404, create 403), corrects marks 90→92 → parent sees nothing before publish (list/card/slip 404), office print preview banner, card + slip 1 page A4 portrait → publish locks (UI banner, marks read-only, API marks/paper/delete 409), results 137/150 = 91.33% A+ 1st, parent home card/list/detail (92/100, 45/50, no `staff_id`), sibling list empty, parent print 1 page each, no preview banner → 8-tab parent bottom bar (announcements+diary+timetable+exams+parent_pwa on): Home/Present/Fees/Notices/Diary/Timetable/Results/More whole, tabs ≥44px tall, no side scroll, Results tab reaches the list → sibling direct card 200 (bug). Unpublish + flag-off re-verified by API probe (parent list empty, card/slip 404, delete 204) since the failing assertion stops that test; the spec asserts them after the fix. Run: `QA_PSQL=<psql cmd> pnpm e2e:api e2e-api/51-exams-api.spec.ts` (needs `PLAYWRIGHT_BROWSERS_PATH=~/workspace/tools/ms-playwright` here).
- Suites: full API **504 passed** (one clean run, 15m20s; exams alone 8); web vitest **56 files / 420 passed**, `tsc --noEmit` clean, eslint clean (full), ruff check + format clean (whole api).
- Screenshots 06/16 re-shot at 360px with the pilot on (published First Term, 4 papers): POSITION/OBTAINED/Mathematics whole after the pwa-mobile nowrap fix, tables scroll in their box, 8-tab labels whole, no page side-scroll. `~/workspace/AR-LMS-v2-screenshots/phase2-exams-results/`.
- Flag/module restored exactly (exams_results/timetable/daily_diary/announcements/parent_pwa off, 0 pilots for them, al-noor modules attendance/fees/students), QA exam/assignment/temp user cleaned, staff link restored. Spec-side fixes only (marks body key, bottom-tab aria-label, child-first cleanup deletes, restore in `finally`).
- Next: backend fix above → security re-check (parent scope) → qa re-run spec 51 (expect 8 passed) → owner. Security owner-decision low unchanged.

## Backend fix — sibling empty card/slip 404 (2026-12-27)

- QA SEND BACK bug fixed: `_published_exam_section`
  (`app/modules/exams/parent.py`) now applies the same condition as the
  parent list — `EXISTS` a paper in `exam_papers` for the child's enrolled
  section — before returning (exam, section). A child whose section sat no
  papers in a published exam (sibling in another section) now gets 404 from
  direct result-card and roll-slip, exactly like an unpublished/missing
  exam, instead of 200 with an empty-subject card/slip. No other change:
  published + enrolled checks, flags, no-store and payloads unchanged.
- Test: `test_parent_sibling_in_section_without_papers_gets_404` in
  `tests/test_exams.py` — same parent/guardian linked to Ali (section A,
  sat the paper) and Esha (section B, no papers); published exam → sibling
  list `[]`, direct card 404, direct slip 404, Ali's card + slip still 200.
  Reproduced before the fix (card 200), passes after.
- `test_exams.py` 9 passed (local portable Postgres 5433 via
  `.env.local-test`); ruff check + format clean on touched files.
- Not pushed/merged/deployed; Neon untouched. Next: security re-check
  (parent scope) → qa re-run spec 51 (expect 8 passed) → owner.

## Security re-check — parent scope fix 5327d28 (2026-12-27)

- Verdict: **PASS** — QA send-back closed on the security side; qa re-run
  spec 51 next, then owner. Reports only, no code edits, no
  push/merge/deploy, Neon untouched. Reviewed 5327d28 only (parent scope).
- Fix verified: `_published_exam_section` is the single gate for both
  parent result-card and roll-slip (the only parent exam routes besides
  the list), and it now applies the list's exact condition — `EXISTS` a
  paper for (exam, the child's enrolled section in the exam session) —
  after the published and enrolled checks. A linked sibling whose section
  sat no papers gets the same `not_found("exam")` 404 as a
  missing/unpublished exam, so list, card and slip now agree and no exam
  name/session/empty-card oracle remains. Bound parameters, and
  `exam_papers` is RLS enable+force via `tenant_table()`, so the new query
  cannot see another tenant's papers.
- No regression: gates before the handler are unchanged (module `exams` +
  `parent_portal` at mount, `exams_results` on the router, `MyChild`
  guardian link re-read per request), as are no-store and payloads (no
  staff ids). A child whose section sat papers still reads card + slip,
  including with marks not entered/absent (`marks_complete=false` path
  untouched); unpublish still hides at once.
- Tests run: `test_exams.py -k "parent or cross_tenant"` 3 passed (local
  portable Postgres 5433 via `.env.local-test`) —
  `test_parent_sibling_in_section_without_papers_gets_404` (sibling list
  `[]`, card 404, slip 404, Ali 200/200),
  `test_parent_sees_only_published_linked_child` (unpublished 404,
  published list/card/slip, other family's child 404, unpublish hides),
  `test_cross_tenant_exam_is_invisible`.
- Owner-decision low from the first security pass (view-holder unpublished
  preview / school-wide exam listing) unchanged. Next: qa re-run spec 51
  (expect 8 passed) → owner.

## QA re-run (2026-12-27, head ef217bd, fix 5327d28)

- Verdict: **READY FOR OWNER** — the QA send-back bug is fixed and the full
  spec passes. Tests/docs only, not pushed/merged/deployed; Neon untouched
  (local portable Postgres 5433 via `.env.local-test` only; the stale API,
  started before the fix, was restarted onto HEAD first).
- E2e `e2e-api/51-exams-api.spec.ts`: **8 passed** (1.1m), production build
  at 360px — flag off (403/no links/routes 404) → pilot al-noor → office
  exam + two-paper date sheet via forms, duplicate 409 → over-total refused
  plainly, bulk marks + absent → teacher scoped to assigned paper (other
  sheet 404) → parent nothing before publish, office print preview 1 page
  A4 → publish lock (UI + API 409), 137/150 = 91.33% A+ 1st, parent
  own-child only, print 1 page → 8-tab bottom bar labels whole → sibling
  direct result-card **and** roll-slip now **404** while published (the
  5327d28 fix), unpublish hides again, office delete 204, flag off hides
  everything. Run: `QA_PSQL=<psql cmd> pnpm e2e:api
  e2e-api/51-exams-api.spec.ts` (needs
  `PLAYWRIGHT_BROWSERS_PATH=~/workspace/tools/ms-playwright` here).
- Restore verified by independent before/after SQL snapshot: flags
  `exams_results`/`timetable`/`daily_diary`/`announcements`/`parent_pwa`
  off with 0 pilots anywhere, al-noor pilots only `dashboard_v2` +
  `parent_portal`, al-noor modules attendance/fees/students enabled (the
  spec left 4 disabled module rows; deleted to restore the exact prior
  state), 0 exams / QA users / teaching assignments, staff link restored.
- Security owner-decision low unchanged (view-holder unpublished preview /
  school-wide exam listing). Next: owner merge/pilot decisions (pilot =
  module `exams` + flag `exams_results` for one school).

## Release (2026-12-27, develop)
- QA READY `796d7e5` fast-forward merged into `develop`; snapshot-pushed to
  GitHub AR-LMS-v2 `develop` `4d44be7` (64 files, excl. untracked
  `apps/web/AGENTS.md` + PNG screenshots). `main`/source untouched.
- Neon 0036 applied before deploy (offline-generated SQL over HTTPS, guarded
  0035 → 0036, one transaction): `exams`/`exam_grade_bands`/`exam_papers`/
  `exam_marks` RLS forced + tenant_isolation, audit triggers, fss_app
  SELECT/INSERT/column-UPDATE/DELETE (bands no UPDATE), role backfill
  verified both live schools (admin/principal view+manage+marks, teacher
  view+marks), `exams_results` off, 0 pilots, no module row anywhere, 0 rows.
- Live: API `/` `/health` `/health/db` 200; `/api/v1/exams` unauth 401
  (was 404); `/api/v1/tenant` has no `exams`/`exams_results`; school login
  (test-school) + Super Admin login 200, no Exams link on the login page.
- Next: owner pilot decision only (security owner-decision low above).
  Screenshots `~/workspace/AR-LMS-v2-screenshots/phase2-exams-results/` 01-16.
