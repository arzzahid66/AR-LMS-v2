# Handoff: M2 student registration wizard

- **Milestone:** Phase 1 · M2 (academics & people)
- **Branch:** feature/m2-registration-wizard (stacked on feature/m3-staff-leave `a5f88f0`, migration head 0025; this slice is 0026). Not merged; push to AR-LMS-v2 only, never source repo, never develop/main.
- **Feature flag:** new `registration_wizard` (starts off for all schools); also needs module `students`. Flag off = today's single long new-student form exactly.
- **Goal (one line):** office registers a student in 4 small steps (student → family/guardians → class → review) instead of one long form, saving through the existing create-student API in one go.
- **Status:** backend ☑ · frontend ☑ · pwa-mobile ☑ · security ☑ · qa ☑ · owner ☐

## Scope (lead, 2026-12-26; PLAN.md M2 "4-step student registration"; prototype `components/admin/register-student.tsx` is the approved flow shape)
1. Same page `/admin/students/new`, same permission `students.manage`, same family search / sibling mode (`?family=`) and plan-cap notice as today. Flag on → wizard; flag off → current form unchanged.
2. Step 1 Student: first/last name, gender, date of birth. Step 2 Family: existing family (sibling mode: guardians optional, one extra guardian allowed as today) or new family (guardian 1 required, guardian 2 optional, address) — exactly today's fields/validation. Step 3 Class: section (optional), roll no (optional), admission no (optional, auto if blank). Step 4 Review: read-only summary of all entered values + Save.
3. Back/Next keep entered values; each step validates only its fields before Next (reuse `studentSchema` rules, split per step — no weaker validation). Nothing is saved until Save on step 4; Save sends ONE existing `createStudent` action/API call (family+guardians+student+enrollment atomic as today). Server/API errors on Save show on review step and keep all values; user can go Back, fix, Save again. Duplicate admission/roll errors keep today's wording.
4. Progress indicator "Step X of 4" + step names, translatable strings (reuse `reg.*`/`acd.*` where they fit), works at 360px, 44px+ targets, focus moves to step heading on step change, errors announced.
5. No new table/endpoint/permission. Backend: migration 0026 adds flag row only (mirror 0024), flag starts off, no pilot rows. API behaviour unchanged.

**Out of scope:** draft/autosave of half-filled registration, photo/documents upload, fee setup at admission, parent login creation, editing an existing student in wizard form, staff profile, teaching assignments.

**Conservative choices for the owner to confirm:** (a) wizard replaces the long form only when flag is on (pilot first), old form stays as fallback; (b) admission no. sits on the Class step; (c) no draft saving — closing the page loses typed values, same as today's form.

## Backend (fss-backend, 2026-12-26)
- **Verdict: DONE** — flag only, API behaviour unchanged, ready for frontend.
- `apps/api/migrations/versions/0026_registration_wizard_flag.py` (revises 0025): inserts
  `registration_wizard` stage `off`, description "Four-step student registration wizard",
  `ON CONFLICT DO NOTHING`; downgrade no-op (row stays), mirroring 0024 exactly.
- No new table/endpoint/permission/module; OpenAPI + generated client unaffected
  (`tests/test_openapi.py` 5 passed, no schema regen needed).
- Applied locally (portable Postgres 5433, `.env.local-test`): row verified stage `off`,
  0 pilot rows; downgrade 0026→0025 and upgrade back both clean, head 0026.
- Test `test_registration_wizard_flag_row_and_stages` in `tests/test_modules_flags.py`:
  row exists (from migration), stage `off` → absent from `/api/v1/tenant` feature_flags
  for both schools; `pilot` + pilot row → present for that school only. Stage/pilot row
  saved and restored, so it still passes once the owner starts pilot rollout.
- Checks: `pytest tests/test_modules_flags.py tests/test_students_api.py` 24 passed;
  ruff check + format + mypy clean on touched files. Full suite is QA's.
- Commit `ca7d470` feat: registration_wizard feature flag, off for all schools (M2).
- For frontend: read the flag from the tenant payload's `feature_flags` list (same source
  as other flags); wizard still needs module `students` + permission `students.manage`;
  Save stays the existing create-student call — no API change to wire.
- For security: nothing new to attack — no endpoint, table, permission or data path;
  flag evaluation is the existing `enabled_feature_flags()` (app role cannot read flag
  tables, already tested). Only check: flag-off path is byte-for-byte today's form.
- Known gaps: none on backend. Pilot enablement is the owner's Super Admin action.

## Frontend (fss-frontend, 2026-12-26)
- **Verdict: DONE** — wizard behind flag + module `students`; flag off renders today's
  `NewStudentForm` exactly (only change in `forms.tsx`: `Select`/`GuardianFields` exported).
- Page: `components/students/new-student-page.tsx` reads school via `getCurrentTenant()`
  (request-cached) and `registrationWizardEnabled()` (`lib/students/flags.ts`, mirrors
  `lib/staff-leave/flags.ts`). Permission gate, family search/sibling card, plan-cap notice
  and parent-login note sit above the form and are untouched in both modes.
- Wizard: `components/students/registration-wizard.tsx` — Student → Family → Class → Review,
  reusing the long form's fields/ids (`AuthInput`, `Select`, `GuardianFields`, same labels).
  Values kept in state across Back/Next; Enter inside a step = Next, never an early save;
  nothing sent until Save on review, which posts all values as hidden inputs in ONE existing
  `createStudent` call (duplicate admission/roll wording unchanged).
- Validation: `lib/students/wizard.ts` splits the unchanged `studentSchema` per step (full
  schema parsed with other steps' fields as known-valid samples, errors filtered to the
  step), so guardian-required/phone/CNIC/date/roll rules are identical; Save re-checks all
  steps and jumps to the first bad one. Server errors show on review (`role="alert"`, form +
  field messages), values kept, Back → fix → Save again works (seen error dismissed on Back).
- A11y/mobile: "Step X of 4: name" (`reg.stepOf` + `reg.step1-4`) with step-name pills
  (`aria-current="step"`), focus to step heading on change, first bad field focused on Next
  (errors via `aria-describedby`), 44px buttons/inputs, wrapping rows — 360px by layout.
  Strings reused (`reg.*`, `acd.new.*`, `common.back/next/none`); only 2 new keys
  (`acd.new.wizardDesc`, `acd.new.autoAdmission`).
- Tests: new `lib/students/wizard.test.ts` (8: per-step errors, sibling vs new family,
  all-steps-pass = full schema passes, navigation clamps, starting defaults). Full web
  vitest 41 files / 265 tests pass; `pnpm typecheck`, `pnpm lint`, `pnpm build` clean.
  Flag left off, no demo data touched; live smoke only (API/web up, page redirects to login).
- Commits `922e5b2` (step validation + flag helper + tests), `700203b` (wizard UI + page).
- Open locally: `~/workspace/tools/start-ar-lms-v2.sh`, turn `registration_wizard` on for a
  pilot school (Super Admin / pilot row; module `students` on), sign in as that school's
  office/principal (seeded logins in `scripts/seed_dev.py`) → Students → Add a student
  (`/admin/students/new`); sibling mode via the family search card (`?family=`) as today.
- For pwa-mobile/QA: real 360px render of all 4 steps + review (long names/address wrap),
  date picker, focus order/heading focus, duplicate admission no. error on review then
  Back-fix-Save, sibling with/without extra guardian, flag off = long form byte-identical,
  module `students` off + flag on = long form, plan-cap + parent-login notices still show.

## PWA / Mobile (fss-pwa-mobile, 2026-12-26)
- **Verdict: PASS** (code-level 360px audit, same method as M3 staff-leave; no live browser
  in this step — real render/screenshots are QA's, list below). Two small layout fixes made.
- **Screens checked (code):** all 4 wizard steps + review on `/admin/students/new`, against
  the mirrored long form (`NewStudentForm`/`GuardianFields`/`Select`, same field ids),
  `AuthInput`/`fieldClass`, `Button`, `Card`, and student-detail's wrapping pattern.
- **No horizontal scroll by layout:** form `max-w-2xl` single column; field grids are
  `grid gap-3 md:grid-cols-2` (one column at 360px); no fixed widths/`min-w-*` except
  `min-w-0` guards; step pills `flex flex-wrap` (4 long names wrap to 2–3 rows, none
  clipped); family-search card above the wizard is unchanged in both modes.
- **Tap targets / inputs:** `fieldClass` = `min-h-11 w-full text-base` (44px, no iOS focus
  zoom) for every input/select incl. native `type="date"` DOB and section/gender selects
  (long section names truncate inside the native control, never overflow the page);
  phone/CNIC/roll keep `inputMode` from the long form. Step pills are non-interactive
  `<li>` (~36px tall) — not tap targets, `aria-current="step"` on the active one.
- **Focus/aria:** "Step X of 4: name" text + pills; focus moves to the step heading
  (`tabIndex={-1}`) on step change, to the first bad field on failed Next/Save, errors via
  `aria-describedby`/`aria-invalid`; server errors on review in `role="alert"` blocks.
- **Fix 1 (review):** rows were label-left/value-right with right-aligned wrapping — a long
  guardian line or home address wrapped right-aligned and hard to read at 360px. Now rows
  stack label-over-value below `sm:` (side-by-side from `sm:` up), value gets
  `[overflow-wrap:anywhere]` (same guard as student-detail) for unbroken phone/CNIC strings.
- **Fix 2 (buttons):** Back/Next/Save were content-width, left-aligned (~70px Next). Now
  `flex-1 sm:flex-none`: full-width Next on step 1, half/half Back+Next and Back+Save at
  360px, unchanged auto width on larger screens. Height already `min-h-11` (44px).
- **Checks:** `pnpm vitest run lib/students/wizard.test.ts` 8 passed; `pnpm typecheck`
  clean; `pnpm eslint components/students/registration-wizard.tsx` clean. Commit `b70f630`
  (layout classes only, no logic/strings/fields touched). No PWA manifest/SW/push change —
  no new route or shell surface in this slice.
- **QA must verify live at 360×800 (flag on, pilot school), screenshots each:**
  1. Step 1 Student (pills wrapped, date picker opens, Next full-width);
  2. Step 2 Family new-family (both guardian cards + address, Back/Next half/half);
  3. Step 2 sibling mode (`?family=`, one optional guardian card);
  4. Step 3 Class (long section name in select, roll/admission hints wrap);
  5. Step 4 Review with long student/guardian names + long address (stacked, no overflow);
  6. Review after duplicate admission-no. Save error (`role="alert"` visible, values kept),
     then Back → fix → Save; 7. flag off = long form unchanged at 360px.
  Also: heading focus announced on step change, first-error focus, no horizontal scroll
  (`scrollWidth <= innerWidth`) on every step.

## Security (fss-security, 2026-12-26)
- **Verdict: PASS** — no critical/high/medium; one low note below, QA next. No code edited.
- **Flag/module gating:** `lib/students/flags.ts:5` needs flag in the API tenant payload
  AND module `students` enabled; flag off renders the unchanged `NewStudentForm`
  (diff in `forms.tsx` is two `export` keywords only). The flag is UI-only by design —
  Save is the same endpoint the long form uses, and module-off still rejects at the API
  (`require_module` on the students router; `test_permissions_and_module_off` passed).
- **AuthZ/tenancy unchanged:** page gate `students.manage` (`new-student-page.tsx:20`)
  sits before the wizard branch; no new endpoint/table/permission (0026 = flag row,
  stage `off`, no pilot rows). Save posts hidden inputs to the existing `createStudent`
  action, which re-parses the full `studentSchema` server-side (`actions.ts:164`) before
  `POST /api/v1/students` (`guard(MANAGE)`, people.py:622); audit triggers untouched.
- **Hidden-input tampering checked:** edited `family_id`/`section_id` gain nothing —
  other school: RLS makes the row invisible → 404; other branch: `_family_visible`
  (people.py:422) / `_resolve_section` + `require_branch` (people.py:532) → 404, and
  the derived branch is re-checked (people.py:640). Sibling mode tampering `g2_*` in
  could add a second extra guardian, but only for a `students.manage` user on a family
  already in their scope, and the long form/API already allowed it — not a new hole.
- **Sample-fill validation (`wizard.ts:46`) is not weaker:** the schema's only
  cross-field rules (guardian required, relation required) live on step-2 fields, and
  that probe carries the real `family_id` + real step-2 values; other steps are
  per-field rules. All-steps-pass ⇒ full schema passes, and the server action + API
  re-validate regardless (relation/gender/lengths enforced again at the API).
- **XSS/leaks:** review values render as React text (escaped, no
  `dangerouslySetInnerHTML`); server errors are the existing mapped messages rendered
  as text; values live in component state + POST body only — nothing in URLs/logs
  (only the pre-existing `?family=` id). Full phone/CNIC on review is the typist's own
  input, same as the long form's fields.
- **Low (non-blocking, fss-frontend, optional):** review rows join name · phone · CNIC
  in one string without `<bdi>` (`registration-wizard.tsx:192`); an Urdu-script name
  could visually reorder the digits. Own just-typed data, display only — wrap the
  `<dd>` value in `<bdi>` when next touched.
- **Tests run:** API `pytest tests/test_modules_flags.py tests/test_students_api.py`
  24 passed (flag stages/pilot isolation, branch-scope 404, module-off, masked PII);
  web `vitest run lib/students/wizard.test.ts` 8 passed.

## QA (fss-qa, 2026-12-26)
- **Verdict: READY FOR OWNER** (two real bugs found live, fixed in QA below; not merged/pushed).
- **Tests:** API `uv run pytest -q` (local-test env): all 413 collected tests pass, but not in
  one clean run — run 1: 402 passed + 12 errors in `test_fees_integrity.py` (QA restarted the
  stack mid-run, Postgres stopped); that file rerun 31 passed. Run 2: 411 passed + 2 failed in
  `test_attendance_alerts.py` while another pytest process shared the same DB/global flag
  stages; both pass on rerun alone (2 passed). Web vitest 41 files / 265 passed, typecheck +
  lint clean; API ruff + format (137 files) clean, mypy clean (136 files). New regression spec
  `e2e-api/43-registration-wizard-api.spec.ts` 1 passed (prod build, QA_PSQL throwaway DB).
- **Bug 1 (fixed): Next on step 3 auto-submitted on entering review** — React reused the button
  DOM node, mutating `type` button→submit mid-click, so a valid registration saved before the
  user could review (duplicate admission errored with no Save click). Fix: distinct
  `key="next"`/`key="save"`. Verified: review waits, Save enabled, no error/student before Save.
- **Bug 2 (fixed): sibling mode created a new family** — `family_id` captured in state at mount
  went stale after soft navigation via "Use this family" (sibling landed in a new family with
  only the extra guardian). Fix: sync `family_id` when the family prop changes (render-adjust).
  Verified in DB: sibling joins the same family, extra guardian added, guardian optional.
- **Live flow** (local stack, flag pilot al-noor only, module students on, principal login):
  empty step 1 Next stays + focus on first name; heading focus on step change; new family
  (2 guardians + long address) → Grade 5-A roll 99, duplicate admission `STU-000001` error on
  review ("This admission number is already used.") with values kept → Back → fix to
  `QA-WIZARD-001` → Save → student detail; DB: student + family + 2 guardians + enrollment.
  Sibling via family search + extra guardian → `QA-WIZARD-002` roll 98, same family in DB.
  Back/Next keep values. 360px pass through all 4 steps (dummy, not saved): scrollWidth = 360
  on every step, long names/address wrap; 390px scrollWidth = 390. No console errors.
- **Flag off:** long form unchanged (all fields + Add student visible, no step indicator),
  390px and 360px, no horizontal scroll.
- **Screenshots:** `~/workspace/AR-LMS-v2-screenshots/m2-registration-wizard/` 01 login,
  02–05 steps 1–4, 06 duplicate error, 07 saved detail, 08 sibling step 2, 09 sibling review,
  10 sibling detail, 11–14 steps 1–4 at 360px, 15–16 flag-off long form 390/360px (390×844
  unless 360; key shots viewed).
- **Cleanup verified by query:** flag stage `off`, pilot rows 0, QA students/guardians/families
  0 (incl. regression-spec data), al-noor students back to 30. Audit rows remain (append-only).
  (Flag was found off once mid-QA — concurrent process on shared local DB — re-enabled, final off.)
- **Not tested:** real device/PWA install, Urdu-script names on review (security low note),
  plan-cap notice live, module `students` off + flag on live (unit/security covered), city-grammar
  pilot isolation live (API test covers), production deploy.
- **Owner try:** turn `registration_wizard` pilot on for al-noor, principal login → Students →
  Add a student, walk the 4 steps (nothing saves until Add student on Check and save), try a
  sibling via the family search. Turn the flag off after.
