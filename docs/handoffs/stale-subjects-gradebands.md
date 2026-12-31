# Stale class-subjects / grade-bands pages cannot restore removed items

Audit of the PROGRESS residual ("class subjects/grade bands/plan modules still
unguarded full-list"): **both school-facing saves are real full-list replaces**
and were stale-vulnerable. `PUT /students/classes/{id}/subjects` deleted every
subject not in the sent list and inserted the rest, so a page loaded before
another admin removed a subject put it back and dropped a just-added one.
`PUT /exams/{id}/grade-bands` deleted all bands and inserted the sent list, so
a stale page restored a removed band and old minimums/labels. Plan modules
(`PATCH /platform/plans/{id}`) is platform console — left untouched per scope,
still a residual. No migration, no new flag/permission/table. Owner residuals
untouched (Fatima pilot flags, online-fees proof decision, platform console
English refusals, VPS/domain/secrets).

## Backend
- Class subjects: `PUT /students/classes/{class_id}/subjects` now requires
  `expected_subject_ids` (the list the editor loaded; both lists capped 256).
  Required, not optional, so no caller saves blind. Set compare under a new
  class-row `FOR UPDATE` lock held to commit — mismatch 409
  `someone else changed this class's subjects; reload the page`, nothing
  written; missing list 422. Order: branch-scope 404, unknown subject 422,
  stale 409, teacher-assigned block 409 (unchanged wording/behaviour).
- Grade bands: `PUT /exams/{exam_id}/grade-bands` now requires
  `expected_grade_bands` (cap 20, set-compared as `(min_percent, label)` under
  the existing exam-row lock, after manage-global 403 / cross-school 404 /
  published 409). Mismatch 409, nothing written; missing list 422. A tampered
  expected list is a mismatch (409), not shape-validated into a write.
- The exam edit form previously saved exam fields, then bands, in two calls —
  a stale bands refusal would still have written the name/session/position.
  `PUT /exams/{exam_id}` now optionally carries `grade_bands` +
  `expected_grade_bands` (both or neither, else 422) and writes fields+bands
  in one transaction after the stale check, so a stale refusal writes
  nothing at all. Callers sending neither (existing tests/API users) are
  unchanged.
- All in-repo callers updated (web actions, `test_students_api`,
  `test_teaching_assignments`, `test_exams`, e2e-api 45/60,
  `scripts/seed_demo_school.py` reads the current list first). OpenAPI + TS
  client regenerated. New tests
  `test_stale_class_subjects_page_cannot_restore_a_removed_subject` and
  `test_stale_grade_bands_page_cannot_restore_a_removed_band`: remove/add →
  stale full save 409 + stored unchanged → reloaded save 200 → missing
  expected 422 → tampered expected 409 → cross-school 404 → no-manage /
  branch-scoped / teacher 403, stored unchanged throughout. Combined-edit
  stale test also proves the exam name/position are not written.
- Verified on isolated throwaway PG16 :55488 (fresh migrate to head 0071 +
  seed, exams module/flag on in the throwaway DB only, Neon/`.env`
  untouched): students+teaching+exams **30 passed**, openapi **5 passed**;
  ruff check/format + mypy touched clean.

## Frontend
- Both forms carry the loaded list in a hidden field (subject ids
  comma-joined; bands as JSON — both already visible on the page, no
  secret). Server actions parse it; a page cached from before this guard
  (field missing/unreadable) is refused with the reload message instead of
  saving blind (`parseExpectedBands` in `lib/exams/rules.ts`, unit-tested).
- Exam edit now sends one guarded PUT (fields + bands + expected) instead of
  two calls. Defect found by the browser journey and fixed: `saveExam`
  revalidated paths even on refusal, re-rendering the form with the other
  admin's bands as the new "loaded" list, so a second Save click silently
  overwrote them. It now revalidates only on success (class-fees precedent);
  repeat stale saves keep refusing until a real reload.
- New `acd.err.classSubjectsChanged` + `ex.err.gradeBandsChanged` in
  EN/Roman/Urdu (i18n 4218/4218 both locales), mapped from the API details in
  `lib/students/errors.ts` / `lib/exams/rules.ts`, answered via
  `getServerT()` (cookie locale). Guard tests pin both mappings to specific
  translated keys and pin the hidden fields + expected sends in source.
- Web unit full **94 files/738 passed**, tsc clean, eslint touched clean,
  prod `next build` clean.

## PWA / Mobile + UI/UX
- Screenshots `docs/handoffs/screenshots/stale-subjects-gradebands/` 01–06
  viewed native (dummy QA class/subjects/exam, seeded city-grammar):
  subjects form desktop, stale refusal desktop + 360, bands refusal
  desktop + 360 + Urdu RTL 360. Refusals readable at both widths, Nastaleeq
  unclipped, overflow X = 0 at 360, save button 44px, profile pill
  top-right only, no help box. Seed branding (blue) shown; no branding code
  touched.

## Security
- No new access: `academics.manage` + branch scope and school-wide
  `exams.manage` unchanged and checked before any compare; cross-school ids
  still 404 first (no oracle). 409 reveals only "changed since you loaded"
  to someone who can already read the list. Tampered/oversized expected
  lists → 409/422, no write. Refused saves write nothing (no audit row);
  successful saves audited as before. Class/exam row locks held only to
  commit, taken after scope checks; no new lock ordering against
  teaching-assignment or marks writes (different rows). Hidden fields hold
  own-class/own-exam values already rendered in the form. Error details are
  static strings. Diff secret scan clean.
- Deploy note: web + API ship together. API-first window: old web saves get
  422 (visible refusal, self-heals on reload). Web-first window: old API
  ignores the extra fields (pre-fix behaviour until API lands). No data
  risk either way.

## QA
- Real journey on the throwaway stack (API :8049, platform :8050, web prod
  :3249, dummy data): principal loads QA class subjects → other admin
  removes English/adds Urdu via API (200) → stale Save → EN refusal desktop
  + 360, stored list still Maths+Urdu. Exam edit loaded with default bands
  → other admin sets Distinction/Pass/Fail (200) → stale Save with a renamed
  exam → refusal desktop + 360, stored name and bands unchanged → Urdu
  cookie, fresh load, other admin restores defaults, stale Save → Urdu RTL
  refusal, stored bands unchanged. Overflow X 0, button 44px.
- Residuals (listed, not scope-crept): plan modules full-list replace in the
  platform console; question-bank paper composition
  (`PUT /questionbank/papers/{id}/composition`, delete+insert) and online-quiz
  question snapshot replace; bulk-upsert sheets that can revert a changed
  value from a stale page (exam marks, staff attendance sheet; student
  attendance already carries `base_records` for its offline queue); student
  import decisions replace. Owner items above unchanged; real-device
  rendering unverified.
- Next: coordinator merge/push; no push from this slice, no migration.

## QA + UI/UX (independent review of 6d210ad)
- Verdict: **READY FOR OWNER**.
- Reran web: `vitest run lib/i18n.test.ts lib/exams/rules.test.ts
  lib/students/students.test.ts` — **3 files / 43 tests passed**.
- i18n counted directly: en/roman/ur **4218/4218/4218** keys, parity test
  green; both new keys present and non-English in Roman/Urdu.
- Wording checked EN/Roman/Urdu for both refusals: each says who changed
  what, "nothing was saved", and the action "reload the page and try
  again" — actionable, no raw API detail, no generic error.
- Backend tests **not rerun** (need throwaway PG; not spun up for this
  review). Inspected both new stale tests + implementation instead:
  remove/add → stale 409 + stored unchanged → fresh 200 → missing
  expected 422 → tampered 409 → cross-school 404 / teacher+branch 403,
  stored unchanged throughout; combined exam edit proves name/position
  also unwritten on stale refusal. Compare sits under class/exam row
  lock after scope checks; `saveExam` and subjects `done()` revalidate
  only on success, so repeat Save cannot adopt the other admin's list.
  Slice author's throwaway-PG run (30 + openapi 5) taken as reported.
- Screenshots 01–06 viewed native (1280×900 desktop, 360×800 mobile):
  subjects form + both refusals desktop/360 and Urdu RTL 360 all
  readable, alert wraps cleanly, Nastaleeq unclipped with open leading,
  RTL button/labels correct, no horizontal overflow or clipped controls,
  profile pill top-right only, no help box, no unmanaged empty space
  (wide desktop Grade input and truncated bottom-nav label are
  pre-existing shell/form layout, untouched by this slice).
- No code change from QA; residuals as listed above stand.

## Security review (fss-security, reports only) — PASS

- Order/no oracle: subjects run `guard(academics.manage)` 403, then
  `_class_branch` 404 (missing, cross-school via RLS, or out-of-branch —
  indistinguishable), unknown-subject 422, lock, compare 409, teacher
  block. Bands/combined edit run `guard(exams.manage)` + manage-global
  403 before `exam_row(lock=True)` 404, published 409, then compare;
  branch-scoped/teacher callers get 403 for existing and nonexistent
  exams alike. Body-shape 422 (missing/oversized expected) is constant
  regardless of the target row, so it leaks no existence. 409 goes only
  to a caller already authorised to read and write that list.
- Cross-tenant: no new query escapes `CurrentTenantDB`/RLS; expected ids
  are only set-compared, never fetched or written, so a foreign subject
  id in `expected_*` is a plain mismatch and in `subject_ids` a 422.
- Tampered/missing expected: missing 422 (required field; both-or-
  neither on combined edit), tampered 409 with nothing written; the
  guard is concurrency, not authz — forging the current list gains an
  authorised manager nothing they could not already save deliberately.
  Duplicate entries collapse in the set compare (same set, no gain).
- Lock race: class `FOR UPDATE` / exam `FOR UPDATE OF e` taken before
  the compare and held by the request transaction to commit (rollback
  on any refusal); `SHORT_LOCK_WAIT` bounds waiting at 2.5s → 503, no
  partial write. Only writer of `class_subjects`/`exam_grade_bands` is
  these endpoints (plus class/exam delete, row-lock serialised).
- Combined edit atomicity: compare precedes the exam UPDATE and band
  replace in one transaction; stale 409, duplicate-name 409, or a band
  failure rolls back fields and bands together. Omitting both band
  fields keeps the old fields-only edit (documented, web always sends).
- Caps/DoS: subjects and expected capped 256 (previously unbounded),
  bands and expected capped 20, labels ≤20 chars; web parser caps too.
- Scope: diff touches no money, flag, permission, migration, Fatima
  pilot, or platform-console code; errors are static strings and the
  422 handler strips echoed input. Secret scan of the diff clean.
- Non-blocking residual: the class lock's row is not checked, so a
  class deleted concurrently after the branch check, with empty
  expected and non-empty wanted, reaches an FK violation (generic
  500, transaction rolled back, nothing written) instead of 404.
  Pre-existing race shape; hardening is one row check after the lock.
