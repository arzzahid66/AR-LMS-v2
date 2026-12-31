# Stale marks page cannot put back old marks

Audit: the marks form (`MarksForm`) sends the **whole roster sheet** on every
save (hidden `marks` JSON of all rows), and `PUT /exams/{id}/papers/{id}/marks`
bulk-upserted it with no stale check. A page loaded before another teacher or
admin corrected marks silently put the old values back on Save — including
clearing a mark entered meanwhile back to blank. Fix follows the role/fees/
subjects/grade-bands precedent. No migration, no new flag/permission/table.
Owner residuals untouched (Fatima pilot flags, online-fees proof decision,
platform console, VPS/domain/secrets).

## Design
- `MarksIn` now requires `expected_entries`: the loaded
  `(enrollment_id, obtained_marks, is_absent)` for exactly the enrollments
  being saved. Because the form saves the whole sheet, the page sends the
  whole loaded sheet; an API caller saving a subset names only that subset,
  so two people editing different students do not false-conflict (pinned by
  test). Missing list = 422 (a page cached from before the guard cannot
  blind-save); a list for different enrollments, tampered, or out of date =
  409 `someone else changed this paper's marks; reload the page`, nothing
  written.
- Compare runs under the existing exam-row `FOR UPDATE` lock (held to
  commit), after scope/permission 404, published 409, roster 422 and
  over-total 422 — order unchanged. No stored row compares as
  never-entered `(null, false)`, same as a cleared mark; absent compares as
  `(null, true)`. A student added to the roster after load is not in the
  sheet and is untouched; a removed student still answers the roster 422.

## Backend
- `apps/api/app/modules/exams/office.py`: `expected_entries` required
  (1–500, unique enrollments, same cap as `entries`),
  `_require_marks_unchanged` before the upsert loop.
- All in-repo callers updated: backend test helper reads the sheet first
  (fresh load) with an explicit `expected` override for stale saves,
  e2e-api 51 (3 PUTs) + 53, `scripts/seed_demo_school.py` names the sheet it
  just read. OpenAPI + TS client regenerated.
- New `test_stale_marks_page_cannot_put_back_old_marks`: office corrects one
  mark + enters another → stale whole-sheet save 409, stored sheet unchanged
  (the typed third mark not written either) → subset save for an untouched
  student from the same old load 200 → reloaded save 200 → missing expected
  422 → tampered/wrong-enrollment/superset expected 409 → unassigned teacher
  404 → published 409 (published wording, before compare) → cross-school
  404, stored unchanged throughout.
- Verified on isolated throwaway PG16 :55531 (55511 was taken; fresh migrate
  to head 0071 + seed, exams module/flag on in the throwaway DB only,
  Neon/`.env` untouched): `test_exams.py` **11 passed**, `test_openapi.py`
  **5 passed**; ruff check/format touched clean; mypy `office.py` clean
  (full mypy has 45 pre-existing errors in 5 files incl. the seed script's
  long-standing ones — none on touched lines).

## Frontend
- `MarksForm` carries the loaded sheet in hidden `expected_marks` (from the
  server entries, never the typed rows); `saveMarks` parses it with
  `parseExpectedMarks` — missing/unreadable refuses with the reload message
  instead of saving blind — and sends `expected_entries` via `marksBody`.
- Defect avoided (stale-subjects lesson): `saveMarks` revalidates **only on
  success**. Revalidating after a refusal would re-render the sheet with the
  other person's marks as the new "loaded" list, so a second Save would
  silently overwrite them. Journey verified a repeat stale Save keeps
  refusing and stored marks stay the newer ones; a second save after a
  successful save (no reload, nobody else touched it) still works.
- New `ex.err.marksChanged` EN/Roman/Urdu, mapped from the API detail in
  `examsErrorKey`, answered via `getServerT()`; i18n parity test green.
  Guard tests pin the mapping, the hidden field, and the expected send.
- Web unit full **95 files/773 passed**, tsc clean, eslint touched clean,
  prod `next build` clean.

## PWA / Mobile + UI/UX
- Screenshots `docs/handoffs/screenshots/stale-marks/` 01–04 viewed native
  (dummy seeded al-noor roster): normal save desktop ("Saved."), stale
  refusal desktop + 360 + Urdu RTL 360. Refusals readable at both widths,
  Nastaleeq unclipped, overflow X = 0 everywhere, save button 44px at 360,
  profile pill top-right only, no help box. Seed branding shown; no
  branding code touched. No UI layout change in this slice.

## Security
- No new access: `exams.manage` branch scope / assigned-teacher
  `exams.marks` checked before any compare; cross-school and unassigned ids
  still 404 first (no oracle). Body-shape 422 (missing/oversized expected)
  is constant regardless of the target row. 409 reveals only "changed since
  you loaded" to someone who can already read and write that sheet.
  Tampered expected → 409, nothing written; forging the current list gains
  an authorised saver nothing they could not already save deliberately.
- Exam-row lock held only to commit, taken before the compare as before;
  `SHORT_LOCK_WAIT` bounds waiting. Refused saves write nothing (no audit
  row); successful saves audited as before. Hidden field holds own-paper
  marks already rendered in the form. Error detail is a static string.
- Deploy note: web + API ship together. API-first window: old web saves get
  422 (visible refusal, self-heals on reload). Web-first window: old API
  ignores the extra field (pre-fix behaviour until API lands).

## QA
- Real journey on the throwaway stack (API :8061, web prod :3261, dummy
  data): principal loads sheet (all 50) → types 88 → Saved → types 89 →
  Saved again from the same page → admin changes another student to 77 via
  API → stale Save refused desktop, repeat Save refused again, stored
  89/77 unchanged. Fresh 360 load → admin 89→93 → stale Save refused,
  stored 93/77. Urdu 360 load → admin 77→79 → stale Save refused in Urdu
  (no English refusal in page), stored 93/79. Overflow 0, button 44px.
- e2e-api spec 51 on the same stack: **6 passed** (flag-off, office setup,
  office marks, teacher scope, parent-hidden, publish lock — the marks
  caller updates verified live); mobile 8-tab test failed on parent-nav tab
  count (5 vs 8, other flags' pilot state in this throwaway) and its
  cleanup hit a pre-existing FK gap (`exam_result_notifications` not in the
  spec cleanup) — neither touches marks; 1 test did not run after it.
- Residuals (listed, not scope-crept): plan modules full-list replace in
  the platform console; question-bank composition / online-quiz snapshot
  replace; staff-attendance bulk-upsert revert; student import decisions
  replace. Owner items above unchanged; real-device rendering unverified.
- Next: coordinator merge/push; no push from this slice, no migration.

## UI/UX (independent review of 5a9aaf8)
- Verdict: **PASS**.
- Screenshots 01–04 viewed native (1280×900 desktop, 360×800 mobile):
  normal save ("Saved."), stale refusal desktop + 360 + Urdu RTL 360.
- Refusal message is actionable in all three languages — who changed
  what, "nothing was saved", and the exact next step "reload the page
  and try again"; no raw API detail, no generic error. Wording is plain
  everyday words: EN "Someone else changed these marks while this page
  was open…", Roman "Yeh number kisi aur ne badal diye the jab yeh page
  khula tha. Kuch save nahi hua. Page dobara load karke phir koshish
  karen.", Urdu the same in Nastaleeq.
- Urdu 360: Nastaleeq two lines, unclipped with open leading, RTL
  correct (absent labels, bottom nav, alert alignment), no English
  refusal text in page.
- Layout: alert wraps cleanly at both widths, no horizontal overflow
  or clipped controls; profile pill top-right only, no help box;
  content dense, no unmanaged empty space (360 card input row and
  sidebar tail are the pre-existing sheet/shell layout, untouched).
  Save button sits below the fold in 03/04 mid-scroll; shell bottom
  padding (`pb-[calc(4rem+…)]`) clears the bottom nav at scroll end.
- Button 44px: code-checked `min-h-11` default size in
  `components/ui/button.tsx`, matches handoff journey measurement.
- Theme: tenant-driven, not a fixed blue gradient — Save/active-nav/
  avatar use `var(--primary-gradient)`; shots show the seed tenant's
  green (AN logo) into its gradient. No branding code touched.
- Marks sheet unchanged from before (same rows, absent checkbox,
  marks box, /100, entered count); only the refusal alert is new.
- No defect found; no product code changed by this review.

## Security review (fss-security, reports only) — PASS

- Order/no oracle: `require_marks_actor` 403, exam/paper 404 (cross-school
  via RLS), `_marks_actor_staff` 404 (out-of-branch, unassigned/inactive
  teacher) — all before published 409, roster/total 422 and the compare.
  Unassigned teacher + tampered expected = same 404 as a nonexistent
  paper (test-pinned), never a 409 oracle. Body-shape 422 (missing/
  empty/>500/duplicate expected) is constant and echoes only the
  caller's own input; the 409 detail is a static string naming no
  student or mark, seen only by a caller who can already read/write
  that sheet.
- Tamper/subset: guard is concurrency, not authz — forging the current
  expected list (readable via the same-permission GET) gains an
  authorised saver nothing they could not save deliberately. Subset
  saves compare+upsert only their enrollments (expected set must equal
  entries set), so no other row is touched; cross-section/cross-tenant
  enrollment in `entries` = roster 422 (same as nonexistent), in
  `expected_entries` only a set-mismatch 409. Expected ids are never
  fetched/written; the compare query runs under `CurrentTenantDB`/RLS.
- Normalisation probes (run vs `MarksIn`/`_require_marks_unchanged`,
  fake session, no DB): duplicate/empty/501/negative/3-decimal/NaN
  expected all 422; stale, null-vs-entered, zero-vs-entered,
  absent-vs-present, superset, wrong-enrollment all 409. Only identical
  states pass — absent-with-value vs absent, cleared vs never-entered,
  `95.0` vs stored `95.00` — no different stored mark slips through.
- Lock/roster/audit: exam `FOR UPDATE` before compare, held to commit;
  paper/exam delete and publish/unpublish take the same lock, so no
  writer races it. Removed-from-roster after load = 422; added
  meanwhile untouched (upsert-only). Refusals write nothing (no audit
  row); `expected_entries` never stored or logged.
- Frontend: hidden `expected_marks` duplicates marks already visible in
  the form — nothing new exposed; parser caps 500, rejects duplicates,
  missing/unreadable refuses. Revalidate-on-success-only keeps repeat
  stale Saves refusing.
- Scope: no migration/flag/permission/money/Fatima change; diff secret
  scan clean. Re-ran web `lib/exams/rules.test.ts` 21 passed; backend
  DB suite not re-run (slice evidence: `test_exams.py` 11 on throwaway
  PG). Residual (pre-existing): lock taken before `_marks_actor_staff`,
  so an unassigned teacher briefly holds it to the 404 rollback and
  lock-wait timing could hint the exam exists; `SHORT_LOCK_WAIT` bounds
  it, shape predates this slice.

## QA (independent review of 5a9aaf8)
- Verdict: **READY FOR OWNER**. No product code changed by QA; no defect found.
- Own isolated throwaway PG16 :55541 (fresh migrate to head 0071 + seed,
  exams module/flag on in the throwaway DB only, Neon/`.env` untouched,
  torn down after): backend `test_exams.py` + `test_openapi.py`
  **16 passed** (11 + 5); web unit `lib/exams/rules.test.ts` +
  `lib/i18n.test.ts` **2 files / 38 tests passed**; web prod
  `next build` clean, API :8071 + web prod :3271, dummy seeded al-noor data.
- Real journey 19/19 checks: principal loads sheet (all 50) → types 88 →
  "Saved." → admin changes Bilal 50→77 via API → principal types 89, Save
  refused ("Someone else changed these marks… Nothing was saved. Reload
  the page and try again."), stored 88/77 unchanged → repeat Save refused
  again, stored still 88/77 → reload shows 77, types 90 → Saved, stored
  90/77. Fresh 360 load → admin Talha→66 → stale Save refused, stored
  Danish 50 / Talha 66, save button 44px, overflow X = 0. Urdu RTL 360
  load → admin Hassan→79 → stale Save refused in Urdu, no English refusal
  in page, stored Ali 50 / Hassan 79, overflow X = 0.
- Screenshots `qa-01`–`qa-04` in `docs/handoffs/screenshots/stale-marks/`
  viewed native: normal save + refusal desktop, refusal 360, Urdu RTL
  360 — all readable, Nastaleeq unclipped, RTL correct, profile pill
  top-right only, no help box, no horizontal overflow or clipped controls.
- Residuals as listed above stand (plan modules, QB/quiz snapshot,
  staff-attendance, import decisions; Fatima pilot/flags, online-fees
  proof decision, real-device rendering unverified). Next: coordinator
  merge/push; no push from QA, no migration.
