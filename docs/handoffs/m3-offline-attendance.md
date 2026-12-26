# Handoff: M3 offline attendance (save-queue)

- **Milestone:** M3 (Phase 1)
- **Branch:** `feature/m3-offline-attendance` (from `develop`)
- **Feature flag:** `attendance_offline` (off for every school; pilot first, R9)
- **Goal (one line):** Teacher marks attendance, taps Save with no connection, and the sheet is sent automatically when the connection returns the same day.
- **Scope:** queue-on-save in teacher sheet (API mode), auto-sync same school day, visible waiting/failed banner, conflict refuse via `base_records`, flag row migration, API + web unit tests.
- **Out of scope:** offline app launch / roster caching (service worker keeps its "nothing about a child on the phone" rule; no names stored), Background Sync, next-day teacher sync (office corrects past days), office/staff sheets, per-row merge, WhatsApp.
- **Status:** backend ☑ · frontend ☑ · pwa-mobile ☐ (browser 360px check pending) · security ☑ PASS · qa ☑ READY FOR OWNER · owner ☐
- **Defaults taken (owner may change):** save-queue only; conflict = refuse whole sheet + reload; queued data = enrollment ids + statuses only (no names), owner-scoped (`slug:userId`), purged after 14 days; alerts/undo window start at sync time; `marked_at` = server sync time.

Spec: what = offline save queue for teacher attendance; who = class teacher on phone (360px); steps = load sheet online → mark → Save offline → stored on phone → auto-send on reconnect/app open same day → parent alerts as today; done = flag off behaves exactly as today, flag on queues + syncs + refuses conflicts, tests pass.

## Backend
- **Verdict:** DONE (ready for frontend/security/qa; not committed).
- **Files:** `apps/api/migrations/versions/0024_attendance_offline_flag.py` (new),
  `apps/api/app/modules/attendance/records.py`, `apps/api/tests/test_attendance_api.py`,
  regenerated `packages/api-client/openapi.json` + `src/schema.d.ts` (platform schema unchanged).
- **Migration 0024** (revises 0023): inserts flag `attendance_offline`, stage `off`,
  `ON CONFLICT DO NOTHING`; no table/column change; downgrade leaves the row (0022/0023
  precedent). Applied locally: `alembic upgrade head` → 0024, flag row verified `stage=off`.
- **Endpoint:** existing `PUT /api/v1/attendance/sections/{section_id}` (`saveAttendanceSheet`).
  `SheetSave` gains optional `base_records: [{enrollment_id, status: P|A|L|LV|HD|null}]`
  (max 1000; null = unmarked when queued). No `base_records` = normal save, unchanged.
- **With `base_records`:** flag off for the school → `403` detail `"feature not enabled"`;
  base enrollment ids not exactly the records' ids → `422` detail
  `"base_records must match records"`. After the section lock + roster validation, if any
  current status differs from both its base status and its queued status → `409` detail
  exactly `"the sheet changed since it was marked; reload the sheet"`, nothing written, no
  alerts queued. Current == queued (repeat sync) is a 200 no-op. Otherwise the existing
  upsert + alert queue run unchanged (alerts/undo window start at sync time).
- **Notes for frontend:** send `base_records` only for a queued/offline save, with the
  statuses as loaded when marking started (null if unmarked); on 409 show reload-the-sheet
  and drop/keep the queue entry per spec — do not retry the same payload expecting success
  unless the sheet now matches. 403 `"feature not enabled"` means the pilot flag was turned
  off: treat as a normal save failure, not a conflict.
- **Tests:** `uv run pytest -q tests/test_attendance_api.py` → 12 passed (2 new: base-match
  save + alerts queued, conflict 409 writes nothing + alerts unchanged, repeat no-op,
  id-mismatch 422 ×2, flag-off 403 + normal save still works).
  `tests/test_openapi.py` → 5 passed. `ruff check .` clean, `ruff format --check` clean on
  changed files, `mypy` clean (132 files).

## Frontend
- **Verdict:** DONE (web unit tests + typecheck + lint green; live offline flow not yet exercised — QA e2e).
- **Files (apps/web only):** new `lib/roll-call/flags.ts` (`offlineEnabled` = flag + attendance module, mirrors leave), `lib/roll-call/offline.ts` (localStorage queue `fss.att.queue:<owner>:<section>:<date>`, parse-validated, memory fallback, id-matched clear, counts, 14-day purge, subscribe/snapshot; ids+statuses only, no names), `components/roll-call/offline-queue.tsx` (banner + flusher), `lib/roll-call/offline.test.ts`.
- **Changed:** `marking-sheet.tsx` (optional `owner`/`offline` props, default = today exactly; queue-before-send with `base_records`, refused clears + error + picks stay, no-answer keeps entry + "Saved on this phone…" never "saved", waiting entry restores picks on mount when roster matches exactly, leave-guard stands down while queued marks are current), `lib/roll-call/actions.ts` (`saveSheet` passes `base_records`; result widened to `{ok} | {ok:false, kind:"refused"|"unavailable", error, error_key}` — 403/404/409/422 refused, scall unavailable = unavailable), `lib/roll-call/sheet.ts` (saveSchema `base_records`, `baseRecords()`), `lib/roll-call/errors.ts` (409 detail → `rc.err.changedSince`), `sheet-page.tsx` (owner/offline only when flag on, not office, `date===today`, editable), `app/(teacher)/layout.tsx` (mounts banner+flusher when flag on), `components/sign-out-form.tsx` (confirm + clear own queue, mirrors fee attempt), `messages/en.ts` (`rc.offline.*`, `rc.err.changedSince`), `lib/roll-call/sheet.test.ts`.
- **Flusher:** own-owner entries only, sequential, in-flight guard; sync on mount, `online`, visibility-visible, entry queued, manual Retry; ≥15s between tries per entry (backoff 15/30/60s, timer wake-up; manual Retry bypasses spacing); success clears (id-matched) + `router.refresh()`; refused → `state:"failed"` + `error_key`, no auto-retry, banner shows section/date/counts + Retry/Discard (confirm). Purges own >14-day entries on mount. 360px: wrapping rows, min-h-11 buttons, theme tokens.
- **Tests:** `pnpm --filter web test` 39 files / 252 tests passed (11 new: 10 queue + 1 base_records); `pnpm --filter web typecheck` clean; `pnpm --filter web lint` clean. Dev web on :3000 hot-reloaded, `/login` 200.
- **How to test locally:** enable `attendance_offline` for the pilot school (backend migration/seed), sign in as its teacher, open today's sheet, mark, go offline (DevTools → Network → Offline), Save → "Saved on this phone…" + banner "Attendance on this phone"; reload → picks restored; go online → banner clears itself within ~15s and sheet shows saved. Conflict: queue offline, change same sheet from office/another login, reconnect → banner failed with changed-since message, Retry/Discard offered. Flag off: no banner, Save behaves as before, no `base_records` sent.
- **Notes for pwa-mobile:** service worker untouched (push-only, no caching/IndexedDB); queue is localStorage, so it survives app close but not storage clear; banner sits above teacher content in layout; check 360px banner + sticky save bar together, and iOS Safari localStorage eviction behaviour.
- **Notes for security:** queue holds enrollment ids + statuses + class/section label only (no names); owner-scoped key (`slug:userId`), other owners never read/sent; sign-out confirms then clears own entries; stored text is fully parse-validated before use (tampered entries ignored); `error_key` validated against message keys before display; server still authorizes every send (403 feature-off / 409 conflict land as failed, not retried).

## PWA / Mobile
<pending>

## Security
- **Verdict: PASS** (no blocking findings; residual notes below).
- **Flag-off unchanged:** no `base_records` = old save path untouched; with it, `require_flag`
  (`records.py:419-425`) 403s before any write, after the existing `guard(MANAGE)` + `_section`
  + editable checks, so permission/tenant behaviour and error ordering are unchanged and flag
  state is not leaked to a caller who cannot use the section. Web: banner/flusher and queue
  props mount only when `offlineEnabled` (flag + attendance module); default marking-sheet
  sends no `base_records` and writes no queue entry. Migration 0024 inserts the flag `off`,
  `ON CONFLICT DO NOTHING`, no schema change.
- **Conflict logic:** check runs under the section lock after roster validation
  (`records.py:439-457`); current ≠ base and ≠ queued → 409 before insert/alerts, so an office
  correction is never overwritten and no alerts/audit rows are produced; current = queued is a
  no-op repeat. Base ids must exactly match record ids (422 otherwise, incl. duplicates via
  length+set). The current-status query has no explicit `tenant_id` but runs in the tenant
  transaction under forced RLS, same pattern as the existing skipped-row query. Note:
  `base_records` is client-supplied, so the check is an integrity guard, not an authz boundary —
  a teacher with `attendance.manage` could already overwrite via a normal save; no privilege gained.
- **Queue storage:** owner key `slug:userId` (`sessionOwner`), all reads/writes prefix-filtered
  to the signed-in owner (`offline.ts:68`); the flusher mounts only with the current owner and
  the server re-authorizes every send under that session, so another user on the same phone
  never reads or syncs the entries. Stored: enrollment ids, statuses, class-section label,
  date — no student names. Sign-out confirms then clears own entries (also when the flag was
  since turned off, which is the right cleanup). Tampered localStorage is fully parse-validated
  (`offline.ts:96`: version, UUIDs, status enum, dedupe, length caps, real date); invalid
  entries are ignored, `error_key` is checked against message keys before display, and the
  label renders as React text. Id-matched clear/update stops a late answer dropping a newer entry.
- **Residual (accepted, spec-consistent):** entries of a user who never signs out stay on the
  phone (ids+statuses only) until they next sign in and the 14-day purge runs; a past-day entry
  is refused by the server next day and lands as failed for Discard, never silently sent.
- **Hygiene:** service worker untouched (not in diff); no secrets/credentials in the diff;
  new error details are fixed strings with no ids, names or cross-tenant data.

## QA
- **Verdict: READY FOR OWNER** (pwa-mobile section still pending in this handoff).
- **API tests:** `uv run pytest -q tests/test_attendance_api.py tests/test_attendance_alerts.py
  tests/test_modules_flags.py` → **65 passed** (incl. 2 new offline tests: base-match save +
  alerts, conflict 409 writes nothing + alerts/audit unchanged, repeat no-op, id-mismatch
  422 ×2, flag-off 403 + normal save OK). Full suite not rerun (396 passed pre-slice on develop).
- **Web:** `pnpm --filter web test` → **39 files / 252 tests passed**; `typecheck` clean;
  `lint` clean. **API lint:** `uv run ruff check .` clean; `uv run mypy` clean (132 files).
- **Live check:** stack restarted on the new code (live OpenAPI now carries `base_records`);
  `GET /health` 200, `/health/db` 200, web `/login` 200. Seeded `admin` login (al-noor,
  X-Tenant) with `attendance_offline` pilot-enabled for al-noor via owner SQL: match save
  (base = current, Grade 5-A, 8 students) → 200; stale-base save → 409
  `"the sheet changed since it was marked; reload the sheet"` and sheet verified unchanged;
  flag set back off → `base_records` save 403 `"feature not enabled"`, normal save 200.
  Cleanup verified in DB: flag stage `off`, pilot row deleted, the 8 attendance rows created
  by the check deleted (0 alert rows existed); audit rows remain, as designed (append-only).
  Browser offline flow (DevTools offline → queue → reconnect) not exercised — covered by unit
  tests + API evidence; owner pilot test steps are in the Frontend section.
- **Git status:** only the 19 expected slice files (13 modified + 6 new incl. this handoff);
  no `.env`/secret files; auto-generated `apps/web/AGENTS.md` deleted. Nothing committed.
