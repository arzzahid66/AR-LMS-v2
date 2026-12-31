# Stale student-attendance sheet guard — online save no longer blind

## Audit (the finding, checked)
- **Confirmed.** `PUT /attendance/sections/{id}` (`records.py save_attendance_sheet`)
  full-sheet upserted whatever the page sent. The loaded-base compare existed only
  for offline-queued sheets: `base_records` was optional and flag-gated
  (`attendance_offline`), so a normal online save from a page left open silently
  put back another teacher's/office correction on every untouched row.
- Precedent followed: marks/fees/roles `expected_*` loaded-state guard, plus the
  offline compare already in this endpoint (section row lock, refuse whole sheet,
  repeat of the same save is a no-op).

## Change
- Backend: exactly one loaded base is now required. Online saves send
  `expected_records` (statuses the page loaded, null = unmarked); offline-queued
  sheets keep sending `base_records` exactly as before. Neither → 422
  `expected_records is required; reload the sheet` (a page cached from before the
  guard can never save blind); both → 422; base ids ≠ record ids → 422
  (`expected_records`/`base_records must match records`).
- Compare under the existing section lock, after the existing permission / section
  404 / date / editable-403 / flag / marked-elsewhere / roster checks (order
  unchanged): refuse the whole sheet 409 when a stored mark differs from both the
  loaded base and the status being saved — so an untouched row another saver
  corrected refuses, nothing is written, no audit row, no parent alerts queued,
  and a repeat Save from the same stale page refuses again. A row already holding
  the saved status needs no write, so repeating the same save (or a repeat offline
  sync) stays a no-op success, as before. Online detail:
  `someone else changed this sheet; reload the sheet`; offline detail unchanged.
- **Old queued sheets decision:** sheets queued by an older page already carry
  `base_records` in the phone queue and replay through the current queue code, so
  they keep the flag gate and repeat-sync no-op untouched. Only a save with no
  base at all (old cached page / hand-made request) is refused. No migration,
  flag, permission or alert-queue change; Fatima pilot and the online-fees proof
  decision untouched.
- Frontend: marking sheet always sends the loaded statuses (`expected_records`
  online, `base_records` through the offline queue); `saveSchema` requires exactly
  one base; the action passes it through and does **not** revalidate on a stale
  refusal (comment pins why: refresh would adopt the other saver's marks as the
  loaded base and a repeat Save would overwrite them). Success revalidates as
  before. New `rc.err.staleSheet` reload wording in EN/Roman/Urdu; the
  missing-base detail maps to it too. OpenAPI + TS client regenerated.
- All in-repo callers updated to send the loaded base: backend test helpers
  (`_body` expected, alerts/leave load-then-save), seed script, e2e-api
  12/13/38/39/40/42 (14's blind 403/404 probes kept — they pin the order).
  Concurrent conflicting saves now refuse instead of last-writer-wins; that test
  asserts 3×200 (winner + agreeing repeats) / 3×409.

## Verified (isolated throwaway PG16 :55531, migrate 0071 + seed, dummy data, Neon/`.env` untouched)
- Backend attendance + alerts + openapi **59 passed**; leave-requests + the
  running-import attendance test **29 passed**; new
  `test_online_stale_sheet_refused_and_repeat_refused` covers untouched-row
  overwrite, repeat refusal, audit/alerts unchanged, reload-save, blind/both/
  mismatch 422s, and 404/403-before-missing-base order. Ruff check+format touched
  clean, mypy `records.py` clean.
- Web unit **95 files / 776 passed**, tsc clean, eslint touched clean, prod
  `next build` clean.
- Journey **17/17** (API :8067, web prod :3267, seeded al-noor): normal save;
  another admin corrected student 2 via API, stale Save refused with the reload
  message, correction kept and the typed Half day not written; repeat Save
  refused again; reload + same change saved; blind API save 422 wrote nothing;
  360 stale refusal overflow X = 0; Urdu RTL refusal at 360 overflow 0.
  Screenshots `docs/handoffs/screenshots/stale-student-attendance/` 01–05 viewed.

## 5-agent verdicts
- **Backend — PASS:** guard under the existing section lock; order, flag gate,
  roster/marked-elsewhere checks and alert queueing unchanged; refusals write
  nothing. Concurrent same-base saves serialise: one sheet wins, conflicting
  sheets 409, agreeing repeats no-op.
- **Frontend — PASS:** loaded statuses travel with every save from the sheet the
  teacher sees; exactly-one-base schema; no revalidate on stale refusal so the
  repeat Save keeps refusing; success path unchanged.
- **PWA-mobile / UI-UX — PASS:** screenshots 01–05 viewed; refusal banner is
  plain ("Someone else changed this sheet after you opened it, so nothing was
  saved. Reload the sheet and mark again."), typed marks stay visible, Save stays
  enabled for the (refusing) repeat, 360 + Urdu RTL wrap with overflow 0, sticky
  Save bar and 44px status buttons unchanged. Roman/Urdu wording checked in
  messages, same everyday "mehfooz" style as the offline refusal.
- **Security — PASS:** probes on the throwaway stack — duplicate expected ids
  422, null base on marked rows with differing records 409, both bases 422,
  `base_records` with the offline flag off 403 (gate intact), no-auth 401 before
  any base check, statuses unchanged after every refusal. Expected statuses are
  a concurrency token, not authz: anyone who may save may already GET the sheet,
  so forging the current base gains an authorised saver nothing they could not
  save deliberately after a reload. Refusal bodies are static strings (no name/
  status leak); cross-tenant section ids keep the existing 404/401 behaviour.
- **QA — READY FOR OWNER:** backend + web suites and the 17/17 journey above,
  screenshots viewed, no defect found. Residuals below stand.

## Residuals
- Deploy note: web + API ship together. API-first window: an old cached page's
  online save gets a visible 422 reload refusal (nothing written); queued offline
  sheets from that page still sync via `base_records`. Web-first window: the new
  page sends `expected_records`, which the old API ignores (pydantic default
  extra=ignore, verified on this model), so saves keep working unguarded until
  the API lands.
- Status-only token: a mark changed and changed back to the loaded status is not
  detected (same as marks/fees precedent; `marked_by`/alerts from the interim
  correction stand, nothing is overwritten).
- Identical-record resave remains a no-op success even with a stale base
  (nothing written) — deliberate idempotency, not an overwrite path.
- Real-device rendering unverified; Fatima pilot/flags and the online-fees proof
  decision untouched. Base: develop `8b89ace` (merge-stale at slice start).
- Next: coordinator merge/push; no push from this slice, no migration.
