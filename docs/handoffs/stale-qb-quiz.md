# Stale paper-composer / quiz-edit pages cannot put back old questions

Audit (confirmed): `PUT /questionbank/papers/{id}/composition` replaced
the whole composition (delete + insert every section/item) with no
loaded-state check, and `PATCH /onlineexams/quizzes/{id}` replaced the
question snapshot with no expected list and no row lock. A page loaded
before another save (author's second tab for a paper; author or office
for a quiz) silently restored removed questions/sections and dropped
added ones. Fix follows the role/fees/subjects/marks precedent. No
migration, no new flag/permission/table. Owner residuals untouched
(Fatima pilot flags, online-fees proof decision, VPS/domain/secrets).

## Design
- Paper: `CompositionIn.expected_sections` (the loaded composition,
  empty for a section-less paper) is required — missing = 422, a page
  cached from before the guard cannot blind-save. Compared under the
  existing paper-row `FOR UPDATE` lock, after scope 404 / author 403 /
  final 409 and the approved-question 422 — order unchanged. Mismatch
  = 409 `someone else changed this paper's composition; reload the
  page`, nothing written. Marks compare as effective marks (the loaded
  page only sees effective marks; override == own marks is the same
  loaded state as no override, test-pinned).
- Quiz: new `QuizUpdateIn.expected_question_ids` (ordered loaded list)
  required — missing = 422. The PATCH now locks the quiz row
  `FOR UPDATE` after the first scope check, re-checks scope/write,
  then draft 409, then compares the ordered stored ids under the lock
  — mismatch = 409 `someone else changed this quiz's questions; reload
  the page`, nothing written (the typed title is not written either).
  Publish/unpublish/close row UPDATEs serialise against the lock.

## Backend (fss-backend verdict: PASS)
- `papers.py`: `expected_sections` required (≤20 sections, unique
  questions, ≤500, same caps as `sections`),
  `_require_composition_unchanged` before the delete/insert.
- `quizzes.py`: `QuizUpdateIn`, quiz-row lock + ordered compare before
  the update/snapshot. Create (`QuizIn`) unchanged.
- All in-repo callers updated (backend tests); no e2e-api/seed caller
  uses either endpoint. OpenAPI + TS client regenerated.
- New tests: `test_stale_composition_page_cannot_put_back_old_sections`
  and `test_stale_quiz_page_cannot_put_back_old_questions` — other save
  mid-edit → stale 409 + repeat 409 + missing 422 + tampered/reordered
  409, stored unchanged; non-author/cross-school/no-permission answers
  precede the compare (404/403, no 409 oracle); final/published 409
  keeps its own wording; reloaded save works.
- Verified isolated throwaway PG16 :55561 (fresh migrate to head 0071 +
  seed, questionbank/onlineexams module+flag on in the throwaway DB
  only, Neon/`.env` untouched): questionbank + onlineexams + openapi
  **20 passed**; ruff check/format touched clean; mypy touched clean.

## Frontend (fss-frontend verdict: PASS)
- Composer carries the loaded composition in hidden
  `expected_composition_json` (from the server paper, never the typed
  sections); quiz edit form carries hidden `expected_question_ids`
  (ordered, from the loaded quiz). Actions refuse missing/unreadable
  expected with the reload message instead of saving blind.
- Both actions revalidate **only on success** (stale-subjects lesson):
  refreshing after a refusal would re-render the hidden loaded list
  from the other save and a repeat Save would overwrite it. Journey
  verified repeat stale Save keeps refusing on both screens, and a
  second save after a successful save still works on both.
- New `qb.err.compositionChanged` + `oe.err.quizChanged` EN/Roman/Urdu,
  mapped from the API detail, answered via `getServerT()`; i18n parity
  green. Guard tests pin mappings, bodies, parser, hidden fields.
- Web unit full **95 files / 774 passed**, tsc clean, eslint touched
  clean, prod `next build` clean.

## PWA / Mobile + UI/UX (verdict: PASS)
- Screenshots `docs/handoffs/screenshots/stale-qb-quiz/` 01–04 viewed
  native (dummy seeded al-noor data): paper + quiz stale refusal
  desktop, paper refusal Urdu RTL 360, quiz refusal Roman 360.
  Refusals readable at both widths, Nastaleeq unclipped, RTL correct,
  overflow X = 0 everywhere, save button ≥44px at 360, profile pill
  top-right only, no help box. No layout change in this slice; seed
  tenant gradient shown, no branding code touched.

## Security (fss-security verdict: PASS)
- No new access: paper scope/author/final and quiz permission/scope/
  draft checks all precede the compare — a stranger with a tampered
  expected list gets the same 404/403 as before, never a 409 oracle.
  Body-shape 422 (missing/duplicate/oversized expected) is constant
  regardless of the target row. The 409 detail is a static string
  naming no question; it only tells an authorised editor "changed
  since you loaded", which their own GET already shows.
- Forging the current expected list gains an authorised saver nothing
  they could not already save deliberately (concurrency guard, not
  authz). Expected ids are never fetched for writing; compare queries
  run under tenant RLS. Refusals write nothing (no audit row);
  successful saves audited as before. Hidden fields duplicate ids/
  sections already rendered in the form — no answer key travels.
- Locks held only to commit; paper lock pre-existed, quiz lock is the
  same row its transitions update. Deploy note: web + API ship
  together. API-first window: old web saves get 422 (visible refusal,
  self-heals on reload). Web-first: old API ignores the extra field.

## QA (fss-qa verdict: READY FOR OWNER)
- Real journey on the throwaway stack (API :8062, web prod :3262,
  dummy data) **25/25**: paper load → other save adds Section B →
  stale Save refused desktop, repeat refused, stored 2 questions /
  11 marks unchanged → reload save + repeat save OK. Quiz load →
  other save drops a question → stale Save refused, repeat refused,
  stored 1 question → reload save + repeat OK. Urdu RTL 360 paper
  refusal (no English refusal in page, button ≥44px, overflow 0);
  Roman 360 quiz refusal (overflow 0). Screenshots 01–04 viewed.
- Residuals (listed, not scope-crept): quiz title/instructions/
  duration/window fields still full-replace without an expected check
  (only the question snapshot is guarded, per slice scope); paper
  metadata PATCH and question edit are single-row writes, unguarded;
  plan modules platform console; import decisions. Owner items above
  unchanged; real-device rendering unverified.
- Next: coordinator merge/push; no push from this slice, no migration.
