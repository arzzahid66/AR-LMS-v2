# Handoff: M2 teaching assignments

- **Milestone:** Phase 1 · M2 (academics & people) — last item of "rest of M2"; next is M5
- **Branch:** feature/m2-teaching-assignments (stacked on feature/m2-staff-profile `5daafb7`, migration head 0027; this slice is 0028). Not merged; push to AR-LMS-v2 only, never source repo, never develop/main.
- **Feature flag:** new `teaching_assignments` (starts off for all schools, pilot-first per RULES R9.4); also needs module `students`. Flag off = today's academics/staff/teacher screens exactly.
- **Goal (one line):** office assigns a subject teacher to each section + subject, and every teacher sees their own classes/subjects in one place.
- **Status:** backend ☑ · frontend ☑ · pwa-mobile ☑ · security ☑ · qa ☑ · owner ☐

Each agent appends its section below. Don't delete earlier sections. If you send work back, add a new dated section instead of editing an old one. ≤ 40 lines per section; verdict first; bullets, not prose.

## Scope / spec (lead, 2026-12-27)

Docs are thin: PLAN.md M2 says "teacher assignments"; docs/demo-sprint.md deferred "subject teaching assignments" after m2-academics-core. Class teacher per section already exists (`sections.class_teacher_id`, `PUT /sections/{id}/class-teacher`). This slice is the missing subject-teacher layer only. Scope below is the smallest coherent reading; owner choices at the end.

**Already exists (do not rebuild):** classes (per branch), sections (class teacher, capacity), subjects (school-wide), `class_subjects` (subjects taught in a class, `PUT /classes/{id}/subjects`), staff (branch, status, linked login), staff profile with `class_teacher_of` summary, attendance marking restricted to class teacher (office = `academics.manage` in branch). Permissions `academics.view|manage` ride module `students`; teacher role holds `academics.view`, so teachers can list all classes/sections in their branch today (open item from m2-academics-core).

1. **New table `teaching_assignments`** (migration 0028, revises 0027): `tenant_id`, `id`, `staff_id`, `section_id`, `subject_id`, audit columns; composite PK/FKs `(tenant_id, x)` to staff/sections/subjects; RLS enable + force + `tenant_isolation` policy; audit trigger; add to leak test. Unique `(tenant_id, section_id, subject_id)` — one subject teacher per section+subject; changing teacher = replace (delete + create, or one PUT that swaps staff). No session column: assignments are current-state like `class_teacher_id` (sections/classes are not session-scoped; enrollments are). Flag row `teaching_assignments` stage `off`, no pilot rows, downgrade keeps flag row (mirror 0026/0027).
2. **Validation (422 unless noted):** staff must exist in tenant, be `active`, and belong to the same branch as the section's class; subject must be in `class_subjects` for the section's class; duplicate section+subject → 409 naming the current teacher is NOT allowed if caller lacks view in that branch (out-of-scope section/staff/subject ids → 404, no existence leak). Removing a subject from a class (`PUT /classes/{id}/subjects`) must not silently orphan assignments: either 409 while assignments exist for removed subjects, or delete those assignments in the same transaction — backend picks one, names it in handoff, tests it (lead prefers 409: office unassigns first, nothing vanishes silently). Deleting staff/section/subject in use already 409s via FKs — extend conflict messages if needed.
3. **API** (in students module, e.g. `academics.py` or new `teaching.py` — backend's call, no cross-module internals): 
   - `GET /teaching-assignments?section_id=&staff_id=` — `academics.view` in the section's branch; rows carry staff/section/class/subject names + branch_id.
   - `POST /teaching-assignments {staff_id, section_id, subject_id}` — `academics.manage` in the section's branch.
   - `DELETE /teaching-assignments/{id}` — `academics.manage` in branch (hard delete is fine: assignment is current-state config, audit_log keeps before/after; mirror class_subjects behaviour).
   - `GET /teaching-assignments/me` — `require_staff`, own linked record only: my subject assignments + my class-teacher sections, one shape for the teacher page. Register before `/{id}`.
   - Staff profile (`GET /staff/{id}` + `/staff/me`) gains `teaching` [{section, class, subject}] summary beside `class_teacher_of` (empty list when none; flag gates UI only, API answers regardless — wizard/staff-profile precedent; module `students` still gates router).
   - No new permission; seeded role defaults unchanged.
4. **Who sees what:** office view/manage per branch as above; cross-branch/cross-school ids → 404. Teacher self view = own assignments only, read-only (office assigns). Parents/students/unlinked: nothing. This slice does **not** narrow teacher `academics.view` (all sections in branch) and does **not** let subject teachers mark attendance — both are owner decisions (KICKOFF-CHECKLIST "Who marks: class teacher only, or any subject teacher?" is still open); listed below, behaviour unchanged.
5. **Pages (flag on):** 
   - Office: on `/admin/academics`, each section gains a "Subject teachers" area listing its class subjects with the assigned teacher (or "Not assigned") and, for `academics.manage`, assign/change/remove controls (staff picker = active staff of that branch only). Keep 360px usable: section cards already exist; assignments inside the section card, no wide table on phone.
   - Staff profile School-role card gains "Teaches" list (subject · class-section) when flag on.
   - Teacher: "My classes" page (`/teacher/my-classes`, linked beside my-leave/my-profile) — class-teacher sections first, then subject assignments grouped by class-section; read-only; empty state tells them to ask the office. Admin-area linked staff get the same via `/admin/my-classes` if that is the my-leave/my-profile pattern.
   - Flag off: no new controls/pages/links reachable (404/no-access like other flag-off screens), academics/staff/teacher screens unchanged.
6. **Tenancy/audit:** no query without tenant context; audit trigger stamps actor; assign/remove/replace appear in `audit_log`. No secrets, no cross-school matching, names never identifiers.

**Out of scope:** timetable/periods (Phase 2), subject-teacher attendance marking, narrowing teacher `academics.view`, co-teaching (two teachers same section+subject), per-session assignment history, workload/period counts, staff CSV import of assignments, Urdu translation (strings translatable only).

## UX design notes (lead)

- Owner direction: fully professional, expert-level, latest UI/UX, easy to use, not traditional — within existing design system + school branding tokens only (CSS variables, no hard-coded colours, no platform branding), 360px first, translatable strings (reuse `acd.*` keys before adding).
- Academics page: per section, compact subject rows (subject name · teacher name or muted "Not assigned" · assign/change/remove affordance ≥44px). Unassigned subjects visibly incomplete (office's to-do), assigned rows calm. Picker is a select of branch staff (name + designation), never free text. Confirm before remove/replace; errors announced `role="alert"`, chosen values kept after refusal (m2-import lesson).
- My classes: grouped cards per class-section (class teacher badge where applicable, subjects as pills/rows), student count if already available cheaply, no edit controls at all.
- States: loading skeleton, empty states with next step, long names wrap (`<bdi>`), heading focus on page open, no horizontal scroll at 360px.

## Done criteria / test plan / security (lead)

- Done: flag off = today's screens; flag on pilot: office assigns/changes/removes per section+subject, duplicate → 409, wrong-branch/inactive staff and subject-not-in-class → 422, cross-branch/cross-school → 404, teacher sees exactly own classes, staff profile shows teaching list, class-subjects removal behaviour as chosen + tested. PROGRESS.md updated by lead after QA READY FOR OWNER; screenshots in `docs/handoffs/screenshots/m2-teaching-assignments/` and `~/workspace/AR-LMS-v2-screenshots/m2-teaching-assignments/`.
- Backend tests: CRUD + replace flow, unique 409, validation matrix, branch scope (view/manage/other-branch), `/me` own-only (unlinked/parent 403), profile summary, class-subjects-removal behaviour, flag off→pilot stages, leak test covers new table, OpenAPI + TS client regenerated (`make gen-client` equivalent for this machine).
- Frontend/e2e: vitest for grouping/label helpers; API-mode spec: pilot flag on → assign teacher to section subject → teacher my-classes shows it → change teacher → remove → flag off hides controls; 360px + desktop, no horizontal scroll (pwa-mobile).
- Security review mandatory (new table + endpoint + permissions): RLS/leak, branch-scope bypass via ids/filters, duplicate-409 info leak, `/me` cannot take an id, flag-off pages unreachable, audit coverage, no personal data beyond names/designation in assignment rows.

**Owner decisions / ambiguities (lead chose conservatively; owner may change):** (a) One teacher per section+subject, no co-teaching. (b) Assignments are current-state, no per-session history. (c) Subject teachers still cannot mark attendance (class teacher only) until owner answers KICKOFF question. (d) Teacher `academics.view` still lists all branch sections; only My classes is own-only. (e) Removing a subject from a class blocked (409) while teachers are assigned to it, if backend adopts lead preference.

## Backend (fss-backend, 2026-12-27)

**Verdict: DONE — ready for frontend.** Full API suite 427 passed (420 before + 7 new); ruff, ruff format, mypy strict clean; OpenAPI + TS client regenerated and client check clean.

- Migration `0028_teaching_assignments.py`: table `teaching_assignments` (tenant_id, composite PK/FKs to staff/sections/subjects, forced RLS + `tenant_isolation`, audit stamp/log triggers, unique `(tenant_id, section_id, subject_id)`, staff index); grants SELECT/INSERT/DELETE + `UPDATE (staff_id)` only. Flag row `teaching_assignments` stage `off`, no pilot rows; downgrade drops table, keeps flag (roundtrip verified locally).
- New `apps/api/app/modules/students/teaching.py`, mounted in students module (module `students` gates; flag gates UI only, API answers regardless — profile precedent). No new permission.
- `GET /students/teaching-assignments?section_id=&staff_id=` (`academics.view` branch scope; rows: ids + staff name/designation, section/class/subject names, branch_id). Out-of-scope filter ids → 404.
- `POST /students/teaching-assignments {staff_id, section_id, subject_id}` 201 (`academics.manage` in section branch). `PUT /students/teaching-assignments/{id} {staff_id}` replaces the teacher in place (spec's PUT option; never left unassigned). `DELETE .../{id}` 204 hard delete, audit_log keeps before/after.
- `GET /students/teaching-assignments/me` (`require_staff`, registered before `/{id}`): `{class_teacher_of: [{section, class, branch_id, student_count}], teaching: [assignment rows]}`; unlinked/parent → 403.
- Staff profile `GET /staff/{id}` + `/staff/me` gain `teaching: [{assignment_id, section, class, subject}]` (empty when none).
- Validation: section/staff/subject unknown or outside caller's branches → 404 (no existence leak); visible but inactive or other-branch teacher, subject not in `class_subjects` → 422; duplicate section+subject → 409 naming current teacher only when caller holds `academics.view` in that branch, else generic (tested with manage-only custom role).
- **Class-subjects removal: 409 chosen** (lead preference): `PUT /classes/{id}/subjects` refuses while teachers are assigned to a removed subject, naming the subjects; office unassigns first. Section/subject delete conflict messages extended for assignment FKs. No staff-delete endpoint exists; FK protects.
- Tests: `tests/test_teaching_assignments.py` (7: CRUD/replace/remove + audit_log INSERT/UPDATE/DELETE with actor, validation matrix, cross-school 404s, branch scope, view-only roles, manage-only 409 name gate, /me + profile, class-subjects 409, flag off→pilot stages); leak test covers the table; conftest teardown updated.
- Run locally: portable Postgres + `.env.local-test` env, `alembic upgrade head` (0028), `uv run pytest -q` in `apps/api`. Neon untouched.
- Frontend next: office subject-teacher rows on academics (list by `section_id`; picker = existing `GET /staff?branch_id=&status=active`, which needs `staff.view` — admin/principal hold it, a manage-only custom role would not), profile "Teaches" from `teaching`, My classes from `/teaching-assignments/me`; all behind flag `teaching_assignments`, flag off = today's screens.
- Security, look closely: branch-scope via ids/filters, duplicate-409 name gate, `/me` takes no id, assignment rows carry names/designation only.
- Known gaps/decisions: moving a staff member to another branch or deactivating them does not remove assignments (class-teacher precedent; office reassigns, `/me`/profile still show them). Teacher `academics.view` and attendance rules unchanged per spec.

## Frontend (fss-frontend, 2026-12-27)

**Verdict: DONE — ready for pwa-mobile.** Web suite 280 passed (272 + 8 new); `pnpm lint` + `pnpm typecheck` clean; e2e spec 45: 5/5 passed live (prod build, 360px).

- Flag `teachingAssignmentsEnabled` (`lib/students/flags.ts`): flag `teaching_assignments` + module `students`. Flag off = today's screens exactly: no Subject teachers area, no Teaches list, no My classes links, `/teacher/my-classes` + `/admin/my-classes` 404 (e2e-verified).
- Office `/admin/academics`: each section card gains "Subject teachers" — one row per class subject (teacher name · designation, or dashed "Not assigned"), header pill counts subjects still needing a teacher. `academics.manage` gets Assign/Change/Remove; picker = `GET /staff?branch_id=&status=active` per branch (name · designation), never free text. Replace and remove confirm inline first (naming current teacher/subject); refusals show `role="alert"` and keep the picked teacher. Manage without `staff.view`: rows read-only + plain note (picker needs staff view).
- Staff profile School-role card gains "Teaches" pills (`Subject · Class - Section`, or "No subject classes assigned") when flag on — office profile, editor view and own profile.
- Teacher `/teacher/my-classes` + admin-area `/admin/my-classes` (my-leave/my-profile pattern): read-only grouped cards, class-teacher sections first with badge + student count, subjects as pills, empty state points to the office, unlinked login gets a friendly card. Links beside My leave/My profile on `/teacher` and `/home`, hidden for unlinked logins (API 403 check, like MyProfileLink).
- Strings: new `acd.teach.*` / `acd.err.teach*` keys; backend 409/422 details mapped in `lib/students/errors.ts` (incl. named-duplicate and class-subjects-409 forms). `<bdi>` on names, ≥44px targets, branding tokens only, heading focus on My classes.
- Helpers `lib/students/teaching.ts` (section rows, unassigned count, Teaches label, My classes grouping) + `teaching.test.ts` (8 tests). Actions `assign/replace/removeSubjectTeacher` in `lib/students/actions.ts`; no backend changes.
- E2E `e2e-api/45-teaching-assignments-api.spec.ts`: flag off → pilot on → assign → teacher My classes → change (confirm) → profile Teaches → remove (confirm) → flag off hides all; restores flag off, deletes its class/people, restores `staff_profile` to its prior state. Run: `QA_PSQL=<psql cmd> API_URL=… PLATFORM_URL=… pnpm e2e:api e2e-api/45-…` (needs `PLAYWRIGHT_BROWSERS_PATH=~/workspace/tools/ms-playwright` here; restart a stale API first or teaching routes 422 via `/{student_id}`).
- Local check: stack via `~/workspace/tools/start-ar-lms-v2.sh`, web :3000, school `al-noor`, logins `principal` / seeded teacher (dev password in seed); turn the flag pilot for al-noor to see it.
- pwa-mobile, check: academics section cards with many subjects at 360px (rows wrap, picker + confirm stack), My classes cards, long teacher/subject names, no horizontal scroll (e2e asserts on the main screens).
- Security/QA, look at: manage-only role (no `staff.view`) sees note not picker; view-only sees rows, no controls; flag-off routes 404; screenshots for owner still to take (QA).
- Commits: `2da23c3` feat, `edc66fe` test. Not pushed.

## PWA / Mobile (fss-pwa-mobile, 2026-12-27)

**Verdict: PASS — ready for security.** No code changes needed; checked live on the local stack (web :3000, al-noor), flag `teaching_assignments` (+ `staff_profile` for the profile page) piloted for al-noor only during the check, restored off after.

- Screens × sizes: `/admin/academics` Subject teachers 360×800, 390×844, 768, 1280; assign picker + change-confirm + remove-confirm 360; staff profile Teaches 360 + 1280; `/teacher/my-classes` 360 + 1280; `/admin/my-classes` 360 (linked teacher and unlinked principal); flag-off academics/my-classes/home 360.
- Stress data (created via API, deleted after): Grade 7 - A with 6 subjects incl. long names ("Mathematics — Algebra & Geometry", "English Language & Literature"), long teacher names + designations, 4 assigned / 2 "Not assigned", beside the seeded Grade 5/6 sections (5 Subject-teachers areas on the page).
- No horizontal scroll anywhere (`scrollWidth == innerWidth` at every size/screen, incl. picker and confirm open); long subject/teacher/designation names wrap inside rows, pills wrap on profile and My classes.
- Tap targets: every visible button/select/link in `main` ≥ 44px tall on all checked screens (0 under-size); Assign/Change/Remove wrap below the names at 360 instead of squeezing; picker label, select, confirm alert and Yes/Cancel stack vertically and stay reachable; no sticky/fixed element overlaps content.
- Branding: tenant green tokens on Save/Yes/header, warn pill for "2 still need a teacher", dashed unassigned rows; no hard-coded platform branding seen.
- My classes: class-teacher badge + student count + subject pills, read-only; `/admin/my-classes` works for the linked teacher, unlinked principal gets the friendly "not linked" card.
- Flag off (before and after): no Subject teachers area, no My classes link on home, `/teacher/my-classes` + `/admin/my-classes` show Page not found — today's screens unchanged.
- Screenshots (7): `docs/handoffs/screenshots/m2-teaching-assignments/` and `~/workspace/AR-LMS-v2-screenshots/m2-teaching-assignments/` — 01 academics 360, 02 assign picker 360, 03 change confirm 360, 04 my-classes 360, 05 staff profile Teaches 360, 06 academics desktop, 07 my-classes desktop.
- Cleanup verified in DB: test class/section/subjects/staff/user deleted, `teaching_assignments` count 0, both flags stage `off` with no pilot rows. Audit-log rows from the test assignments remain (expected).
- Minor, not blocking: the native select truncates a very long picked name at 360 (full name still in the row above and in the confirm text); section cards make academics a long scroll with many sections — acceptable, headings/pills keep it scannable.

## Security (fss-security, 2026-12-27)

**Verdict: PASS — ready for QA.** No critical/high/medium findings; 3 low notes below, none blocking. Reviewed diff `5daafb7..a519de8` against RULES R1/R2/R8/R9; no code edited, no new dependencies, no secrets in diff.

- Migration 0028 verified live (local DB, alembic 0028): RLS enable + force, `tenant_isolation` USING + WITH CHECK on `app.tenant_id` (fail-closed), composite PK/FKs `(tenant_id, staff/section/subject)`, unique `(tenant_id, section_id, subject_id)`, `audit_stamp` + `audit_log` triggers present, grants to `fss_app` = SELECT/INSERT/DELETE + `UPDATE (staff_id)` only (no other column updatable), `fss_app` not superuser/BYPASSRLS, `audit_log` has no app UPDATE/DELETE grant. Flag `teaching_assignments` stage `off`, 0 pilot rows, 0 assignments after PWA cleanup.
- Endpoints (`teaching.py`): list scoped to caller's `academics.view` branches in SQL, out-of-scope `section_id`/`staff_id` filters → 404; POST/PUT/DELETE require `academics.manage` in the section's branch, unknown/cross-branch/cross-school ids → 404 (no existence leak), visible inactive/other-branch teacher and subject-not-in-class → 422. Duplicate 409 names the current teacher only with `academics.view` in that branch, generic otherwise, including the unique-race path (`conflicts` mapping). All SQL parameterised; no owner/superuser connection.
- `/teaching-assignments/me` takes no id, `require_staff` own linked record only (unlinked/parent 403), registered before `/{id}`; rows carry names/designation + class/section/subject names only, no CNIC/phone/email. Staff-profile `teaching` summary rides the existing branch-checked `GET /staff/{id}` / own-only `/staff/me`; masking unchanged.
- Class-subjects removal 409 (`academics.py`) names only school-wide subject names to a manage caller in that branch; section/subject delete conflicts extended; hard delete/replace covered by audit_log INSERT/UPDATE/DELETE with actor (test-verified).
- Frontend: flag off → no Subject teachers area/Teaches/My classes links, both my-classes routes `notFound()`; view-only sees rows, no controls; manage without `staff.view` gets the plain note, no picker; server actions rely on API permission + branch checks (flag gates UI only, per spec). No `dangerouslySetInnerHTML` in new components.
- Probes run: `pytest tests/test_teaching_assignments.py tests/test_tenant_isolation.py` → 25 passed (leak test covers the new table); live unauthenticated list + `/me` → 404 (no tenant, fail closed). Nothing piloted; flags/data left as found (off/clean).
- Low (frontend, optional): `academics-page.tsx:20,101` — `manage` is any-branch, so a branch-scoped manager sees Assign/Change/Remove in a view-only branch; submit correctly 404s server-side, no leak beyond rows already visible. Fix if desired: per-branch `can` check.
- Low (backend, accepted precedent): `staff.py:242` profile `teaching` (like `class_teacher_of`) is not branch-filtered — after a staff branch move, a `staff.view` caller in the new branch sees old-branch class/section/subject names (names only, no personal data). `/me` also answers for an inactive linked record (require_staff precedent).
- Low (backend, integrity): assign (`teaching.py:186` taught-check → insert) vs class-subjects removal (`academics.py:270` check → delete) take no shared row lock; concurrent calls can leave an assignment for a subject no longer taught in the class (orphan config, office-deletable, no leak). Fix if desired: `SELECT … FOR UPDATE` on the class row in both paths.

## QA (fss-qa, 2026-12-27)

**Verdict: READY FOR OWNER.** No product bugs found; no code changes in QA (two QA-script assertion races fixed in the throwaway script only).

- API full suite: 427 passed in one clean run (an earlier run overlapped a concurrent pytest on the shared DB: 8 attendance-alert failures, all green on rerun and in the clean full run).
- Web: vitest 280 passed / 43 files; `pnpm typecheck`, `pnpm lint`, api-client check clean. API lint: ruff check, ruff format --check (142 files), mypy strict (141 files) clean.
- E2E spec 45 (prod build, 360px): 5/5 passed — flag off unchanged, assign, teacher My classes, change + profile Teaches, remove + flag off hides.
- Live flow (local stack, demo school al-noor only, 390×844): piloted `teaching_assignments` (+ `staff_profile` for profile) → office assigned Mathematics teacher via picker (Science pre-assigned, English "Not assigned", "2 still need a teacher") → teacher My classes showed class-teacher badge + own subjects only, read-only → staff profile TEACHES listed both → change with confirm naming current teacher, first teacher lost the subject → remove with confirm back to "Not assigned" → flag off: no Subject teachers area, no My classes link, `/admin/my-classes` and `/teacher/my-classes` Page not found. No horizontal scroll on academics/picker/My classes/profile.
- Screenshots 390×844 (dummy QA data only): `08-academics-subject-teachers-390.png`, `09-assign-picker-390.png`, `10-my-classes-390.png`, `11-staff-profile-teaches-390.png` in `docs/handoffs/screenshots/m2-teaching-assignments/` and `~/workspace/AR-LMS-v2-screenshots/m2-teaching-assignments/` (plus earlier 01–07 360/desktop set), visually checked.
- Cleanup verified in DB: both flags stage `off`, 0 pilot rows, `teaching_assignments` count 0, QA class/subjects/staff/user deleted; seeded principal login still works (passwords untouched). Audit-log rows from test assignments remain (expected).
- Security lows left as-is (non-blocking): any-branch manage buttons in view-only branch (server 404s), profile teaching names after branch move, assign vs class-subjects-removal race.
- Not tested: real phone/PWA install, Urdu-script/long real names beyond PWA stress data, production deploy, co-teaching (out of scope).
- Owner decisions: (a) one teacher per section+subject, (b) current-state only, (c) subject teachers still cannot mark attendance, (d) teacher `academics.view` unchanged, (e) removing a taught subject blocked 409 while assigned. Next: M5.
