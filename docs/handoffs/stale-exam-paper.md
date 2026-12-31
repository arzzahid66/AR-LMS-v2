# Stale exam-paper edit cannot put back old total/pass marks

## Audit (candidates checked, one gap chosen)
- Already guarded (not re-done): role permissions, class fees, class subjects,
  grade bands, marks, staff + student attendance, QB composition, quiz
  questions, quiz/paper metadata.
- Checked and left for later slices (blind, lower weight than marks): timetable
  entry PUT (one period), syllabus topic PATCH + reorder (reorder already 422s
  unless the exact current topic set is sent), diary upsert (one entry, 2-day
  lock), announcement PUT (title/body/audience), branding PATCH (partial,
  coalesce), fee discount-settings PUT (one approval-limit %), salary
  structures (insert-only versions, no edit), chat participants (add-only),
  live-class series PATCH, website settings PUT, shop product PATCH (partial),
  certificate template PATCH, ID cards (issue/revoke only, no settings save),
  namaz settings PUT, LMS lesson PATCH. Exam metadata PUT (name/session/
  position) is also still blind when bands are not sent — noted as residual.
- **Chosen (marks weight):** `PUT /exams/{id}/papers/{id}` full-replaced
  section/subject/date/times/**total_marks/pass_marks** blind. A page left open
  while another admin corrected total 100→50 / pass 40→20 silently restored
  100/40 when the first admin saved only a date move — percentages and pass/fail
  for the whole section change with no trace of intent. Section/subject were
  only protected once marks exist; total/pass never were.

## Change
- Backend: paper edit now takes `PaperUpdate` = paper fields + required
  `expected_fields` (the section/subject/date/times/total/pass the page
  loaded; create still takes plain `PaperIn`). Missing → 422 (a page cached
  from before the guard can never save blind). Compare runs under the existing
  exam-row lock (every paper writer takes it), after the existing permission /
  published-409 / paper-scope-404 / target / marks-exist checks (order
  unchanged), before any write: mismatch → 409
  `someone else changed this paper; reload the page`, nothing written, and a
  repeat Save from the same stale page refuses again. Decimal marks and
  minute-truncated times compare by value (50.00 = 50, 09:00:00 = 09:00).
  No migration, flag, or permission change; Fatima pilot and the online-fees
  proof decision untouched.
- Frontend: edit form carries the loaded fields in a hidden `expected_paper`
  field (`loadedPaperFields`); the action refuses missing/unreadable loaded
  fields with the reload message instead of saving blind, and revalidates
  **only on success** (comment pins why: refresh would adopt the other admin's
  paper as the new loaded base and a repeat Save would overwrite it). New
  `ex.err.paperChanged` in EN/Roman Urdu/Urdu; detail mapping checked before
  the marks mapping so the two 409s never cross. OpenAPI + TS client
  regenerated; all in-repo callers updated (backend tests; e2e-api only reads
  papers / saves marks, seed does not edit papers).

## Verified (isolated throwaway PG16 :55831, migrate 0071 + seed, dummy al-noor, exams on in throwaway only, Neon/`.env` untouched)
- Backend exams + openapi **17 passed**, incl. new
  `test_stale_paper_page_cannot_put_back_old_total_and_pass`: correction kept,
  typed date not written, repeat refusal, blind 422, far-branch 404 / teacher
  403 before compare, reload-save. Ruff check+format touched clean, mypy
  `office.py` clean.
- Web unit **95 files / 781 passed** (new parseExpectedPaper/loadedPaperFields/
  mapping tests), tsc clean, eslint touched clean, prod `next build` clean.
- Journey **20/20** (API :8087, web prod :3287): loaded 100/40, other-admin
  correction 50/20, stale date-only Save refused, repeat refused, reload shows
  50 and saves, blind API 422 wrote nothing, 360 refusal overflow 0, Urdu RTL
  refusal at 360 overflow 0. Screenshots
  `docs/handoffs/screenshots/stale-exam-paper/` 01–05 viewed (02/04/05 native:
  refusal banner plain, typed values stay visible, Nastaleeq unclipped RTL).

## 5-agent verdicts
- **Backend — PASS:** guard under the existing exam lock; permission/published/
  scope/target/marks order unchanged; refusals write nothing. Concurrent
  same-base saves serialise on the exam lock: first wins, second sees new
  fields and 409s.
- **Frontend — PASS:** loaded fields travel with every edit save; missing/
  unreadable refuses locally with the reload message; no revalidate on refusal
  so repeat Save keeps refusing; create path unchanged; success revalidates.
- **PWA-mobile / UI-UX — PASS:** screenshots 01–05 viewed; refusal actionable
  in EN/Urdu ("Someone else changed this paper while this page was open.
  Nothing was saved. Reload the page and try again."), form unchanged, tenant
  theme (green→blue gradient from branding, not a fixed blue), 360 + Urdu RTL
  overflow 0, Save button unchanged.
- **Security — PASS:** probes on the throwaway stack — tampered expected total
  409, impossible expected shape (pass > total) 422, no-auth 401 before any
  compare, cross-school 403 (module/flag gate, no existence leak), identical
  resave 200 no-op, stored paper unchanged after every refusal. Expected
  fields are a concurrency token, not authz: anyone who may edit may already
  GET the paper, so forging the current fields gains an authorised saver
  nothing they could not save deliberately after a reload. Refusal body is a
  static string (no marks/date leak).
- **QA — READY FOR OWNER:** suites + 20/20 journey above, screenshots viewed,
  no defect found. Residuals below stand.

## Residuals
- Deploy note: web + API ship together. API-first window: an old cached page's
  paper edit gets a visible 422 (nothing written). Web-first window: the new
  page sends `expected_fields`, which the old API ignores (pydantic default
  extra=ignore), so edits keep working unguarded until the API lands.
- Exam metadata PUT (name/session/position_enabled) is still a blind replace
  when bands are not sent with it; discount-limit, announcement, diary,
  timetable and the other audited candidates above remain for later slices.
- Value-only token: a paper changed and changed back to the loaded fields is
  not detected (same as marks/fees precedent; nothing is overwritten).
- Real-device rendering unverified; Fatima pilot/flags and the online-fees
  proof decision untouched. Base: develop `0e84ecc`.
- Next: coordinator merge/push; no push from this slice, no migration.
