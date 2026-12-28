# Handoff: teacher-assign UX fix + principal demo seed

- **Branch:** `feature/teacher-assign-ux` from `develop` (`ae7aadd`)
- **Owner live test (2026-12-28):** add student/staff/grade/class/subject OK, but assign teacher to class not findable; Teachers section confusing; assignment not showing.
- **Status:** implemented + tested locally on isolated DB `fss_assign_fix` (portable Postgres 5433, migrated 0045, seeded al-noor). **Not merged, not pushed, Neon/live untouched** — coordinator merges/deploys and seeds the live test school (name unchanged).

## Root cause (reproduced before the fix)

1. Teachers tab was a dead end when the `teaching_assignments` flag was off (the default): only "not switched on… Class teachers are set in the Sections tab."
2. Even flag-on, the Teachers tab showed the class teacher as read-only text; assigning lived only in Sections as a bare dropdown + "Save", with no visible chip showing who is assigned.
3. Classes cards showed no teacher at all; staff list had no assign entry (and no View when `staff_profile` flag off); "Assigned classes →" links 404'd when `staff_profile` was off.
4. Subject rows said "Not assigned" / "Every subject has a teacher", and the no-subjects text pointed "below" when subject picking is in the Subjects tab.

## Fix (web only, no API/migration/flag change)

- `ClassTeacherForm` (forms.tsx): always a visible chip — green "✓ Class teacher: Name" or amber "No teacher assigned" — plus one clear **Assign class teacher** / **Change class teacher** button opening the picker ("Save class teacher", remove option labelled plainly, no-staff state links to Add staff).
- Teachers tab: class-teacher assignment always works (flag off only hides the subject-teacher part, with a plain note); class filter chips; students pill per section.
- Sections tab: same chip + Assign button; "Assign teachers →" cross-link; profile link only when `staff_profile` is on.
- Classes cards: per-section teacher chips ("Grade 5 - A: Ayesha Khan" / "…: No teacher assigned") + **Assign teachers** button.
- Subject teachers: "No teacher assigned", "All subjects have a teacher", no-subjects text points to the Subjects tab with a link; no-staff links to Add staff.
- Staff profile Assigned classes: "Assign class teacher" / "Assign subject teacher" buttons, amber empty-state chips. Staff list: **Assign classes →** per active staff member (profile when flag on, Teachers tab otherwise).
- Plain labels in `messages/en.ts` only; permissions/flags/APIs unchanged (subject assignments still flag-gated per RULES R9).

## Demo seed (`apps/api/scripts/seed_demo_school.py`)

API-driven, idempotent, stdlib-only; never creates a school, never changes its name. Adds Grade 5/6, sections A, 6 subjects picked for both classes, 3 teachers (Ayesha Khan class teacher Grade 5-A English/Urdu; Bilal Ahmed class teacher Grade 6-A Mathematics/Science; Fatima Noor Islamiyat/Computer), 6 students DEMO-001..006 with guardians/addresses/blood groups, tuition fee structure (Rs 3,500 / Rs 4,000), current-month challans, one cash payment (DEMO-001), today's attendance, English diary homework, Monday timetable periods 1–3, First Term Exam (Demo) with English+Mathematics papers/marks published, parents-meeting announcement, parent login `demo.parent1` (one-time temp password printed once on creation).
Feature flows whose module/flag is off print `SKIP …` and continue; switch on and re-run.

Coordinator steps for the live test school (after merge/deploy):
1. In Super Admin, for the test school only: modules `students, attendance, fees, diary, timetable, exams, announcements` on; flags pilot for that school: `teaching_assignments, staff_profile, daily_diary, timetable, exams_results, announcements, parent_portal`. Do not rename the school.
2. Run (env from Vercel/coordinator, never commit):
   `DEMO_API_URL=<live api> DEMO_TENANT_SLUG=test-school DEMO_BASE_DOMAIN=<SCHOOL_BASE_DOMAIN> DEMO_INTERNAL_SECRET=<INTERNAL_TENANT_SECRET> DEMO_USERNAME=<admin> DEMO_PASSWORD=<admin password> python apps/api/scripts/seed_demo_school.py`
   (`--dry-run` first if wanted; re-running is safe.)
3. Hand Abdul: admin login (existing), parent `demo.parent1` + the one-time temp password printed by the script.
4. Demo path: Home → Students (DEMO-001) → Classes and subjects → Teachers tab (chips + Assign) → Attendance → Fees (challans, collected today) → Daily diary → Timetable → Exams & results → Announcements → sign in as parent.

## Tests (isolated local stack only)

- Web unit: 70 files / 546 passed (+3 class-teacher-form). `tsc` + `eslint` clean.
- API relevant: students/teaching/staff-profile 25 passed. Seed script ruff + format clean; run 3× idempotent (flags off → SKIPs, flags on → all flows, re-run → no duplicates).
- e2e-api new spec 62 (full owner flow in UI: add class/section/subject/teacher/student → assign class teacher with flag OFF → chips on Teachers/Sections/Classes → flag ON subject teacher → staff profile → 360px): 3 passed.
- e2e-api 09 + 11 + 45 + 60 (updated to the new flow/labels): all passed (22 + rerun 16 after starting platform API; first 2 failures were local harness: platform API not running + SQL shim role).
- Principal demo walkthrough (seeded al-noor): dashboard, students, teachers-assign, classes, staff, attendance, fees, collect, diary, timetable, exams, announcements, parent view — all PASS.
- Screenshots: `~/workspace/AR-LMS-v2-screenshots/teacher-assign-fix/` (before-01..04, 01..14 step-by-step) and `~/workspace/AR-LMS-v2-screenshots/demo-flow/` (01..13).
- Bugs found+fixed during seeding: timetable teacher clash (staggered subjects), marks re-save after publish (skip when published), attendance sheet needs every student + has no admission_no (filter by name, mark all).

## Residuals / owner decisions

- Subject-teacher assignment still needs the `teaching_assignments` flag pilot-enabled per school (by design, RULES R9) — coordinator enables it for the test school in step 1 above; class-teacher assignment works regardless.
- Live seeding not done here (no Neon/live access in this slice); coordinator runs the script after deploy.
