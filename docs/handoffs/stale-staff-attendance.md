# Stale staff-attendance sheet guard — audit first, one real gap closed

## Audit (the finding, checked)
- **The sheet was already version-guarded; it is not a blind bulk upsert.**
  Every `staff_attendance` row carries `version` (migration 0018, NOT NULL,
  starts 1). `PUT /attendance/staff/sheet` takes the branch-row lock, re-reads
  the sheet under it, and a changed record is written only when the sent
  loaded `version` equals the stored one — else 409
  `someone else changed these records; reload the sheet` and the whole
  request rolls back (including other people's new marks in the same save).
  The upsert itself also re-checks `version = excluded.version - 1`, so a
  mark made meanwhile from another branch's sheet or by QR scan (scan also
  increments `version`) refuses instead of overwriting. An identical record
  is not rewritten (idempotent retry after a lost response).
- **Offline: staff attendance has no offline queue.** Only the student
  roll-call queues (`lib/roll-call/offline.ts`, enrollment records +
  `base_records`). The staff form's offline path keeps the typed marks on
  screen with an error and sends nothing; the service worker does not handle
  staff navigations. So no replay path exists for this guard to break, and
  nothing was queued or replayed in this slice.
- **Frontend already resolves conflicts explicitly.** Only dirty rows are
  sent, each with the version typing started from (`edit.base`). On the 409
  the action revalidates so the fresh rows render beside the typed edits;
  rows whose base no longer matches are flagged "Saved by someone else",
  Save is disabled, and the office must choose "Keep my entry" (base moves
  to the fresh version — an informed overwrite) or "Use saved entry" per
  person. Untouched rows are never sent; an untouched preselected
  approved-leave LV still carries its loaded version and refuses if the
  person was marked meanwhile. Refusal wording `sta.err.stale` already
  exists in EN/Roman/Urdu via `getServerT()` (i18n parity unchanged).
  Deliberately **not** changed to the subjects/fees "never refresh on
  refusal" shape: that rule exists where refresh would silently adopt the
  other admin's list as the new loaded list; here refresh is what powers
  the conflict choice, and Save cannot run until it is made. A comment in
  `lib/staff-attendance/actions.ts` now pins why the refresh is safe.
- **The one real gap:** `version` was optional in the API schema. Omitting
  it for a marked person still refused 409 (null ≠ stored) and identical
  values were a no-op, but omitting it for an unmarked person created the
  record blind — a caller (or a page cached from before the guard) could
  save without ever loading the sheet, unlike the role/fees/subjects
  precedent where the expected loaded state is required.

## Change
- Backend: `StaffRecord.version` is now required-but-nullable
  (`version: int | None`, no default). Missing → 422, nothing written;
  explicit `null` still means "was unmarked when loaded". This is the
  expected-loaded token for this sheet — a second `expected_*` values list
  was not added: the version is strictly stronger (it also catches a
  change-and-change-back and note/attribution-only changes) and duplicating
  it would churn the conflict UX for no safety gain. Permission / branch
  scope 404 / future-date / past-day office+reason order untouched;
  cross-tenant behaviour unchanged. No migration, flag or permission.
- All in-repo callers updated to send `version` explicitly: backend test
  helper `_rec` (default `None`), two direct bodies in
  `test_staff_leave.py`, e2e-api 31/33 (`version: null` for fresh marks).
  Web already always sent it (`records()` + `saveSchema` requires the key);
  OpenAPI + TS client regenerated (`version: number | null` required).
- Tests: `test_two_saves_do_not_overwrite_each_other` extended — stale save
  409 with the other person's mark unwritten (existing), missing `version`
  422 nothing written, explicit-null-on-marked 409, fresh save with loaded
  versions 200. Web unit: `saveSchema` now also pinned to reject a record
  with no `version` key; conflict/base behaviour was already pinned.

## Verified (isolated throwaway PG16 :55512, migrate 0071 + seed, dummy data, Neon/`.env` untouched)
- Backend staff-attendance + staff-leave + owner-decisions **33 passed**;
  openapi **5 passed**. Ruff check touched clean; mypy `staff.py` clean.
  (`ruff format --check` flags one pre-existing hunk in
  `test_staff_attendance.py` also present on HEAD — left untouched.)
- Web unit **95 files / 770 passed**, tsc clean, eslint touched clean,
  prod `next build` clean.
- Journey (API :8062, platform :8063, web prod :3262, seeded
  city-grammar, dummy QA branch/staff): normal save of two Present marks
  saved; office then typed Leave for one person while another admin saved
  Absent + note via API — Save refused with the stale message, conflict box
  showed the saved entry, Save stayed disabled, stored row remained
  Absent + note (version 2); blind API save without `version` answered 422
  and wrote nothing. Screenshots
  `docs/handoffs/screenshots/stale-staff-attendance/` 01–03 viewed
  (normal save desktop, stale refusal desktop + 360); overflow X at 360 = 0.
- Journey-found defect fixed: after any save the branch/date filter form
  rendered twice (the form's `key` plus the save revalidate). The key now
  sits on the date input only; verified one filter form after save and
  after reload. Other keyed filter forms exist elsewhere (fee reports,
  platform) — they only duplicate if a server action revalidates their
  layout while open; not audited here, left as a residual.

## Residuals
- Deploy note: web + API ship together. API-first window: any caller still
  omitting `version` gets a visible 422 (the current web always sends it,
  so in practice only a pre-guard cached page, which then reloads). No data
  risk either way.
- Identical-record resave remains a no-op success even with a stale
  version (nothing written, current sheet returned) — deliberate
  idempotency, not an overwrite path.
- QR scan exit/entry writes keep their own rules (they increment
  `version`, so sheet saves detect them); scan-side concurrency was out of
  scope. Marks bulk-upsert and plan-modules residuals from the subjects
  handoff stand. Fatima pilot/flags, online-fees proof decision,
  real-device rendering unverified.
- Next: coordinator merge/push; no push from this slice, no migration.

## UI/UX review — PASS (2026-12-31, screenshots 01–03 viewed native, no product code changed)
- **Stale refusal + choice is clear (02 desktop):** typed LV stays selected with a
  "Not saved" badge; the red conflict box names the saved entry in full
  ("Saved by someone else: Absent · called in sick · Marked by admin") and offers
  two equal, side-by-side choices — "Keep my entry" / "Use saved entry" — so whose
  entry wins is never ambiguous. Below it the refusal banner, the amber
  "Choose what to keep before saving. People to check: 1" state and a disabled
  "Save changes (1)" make it plain nothing saved and Save waits for the choice.
  Normal save (01) likewise reads cleanly: "Attendance saved." + "No changes to save".
- **Wording is plain in all three locales** (messages checked, not just EN):
  `sta.err.stale`, `sta.state.conflicts`, `sta.conflict.title/mine/theirs` exist in
  EN/Roman/Urdu with everyday words and no jargon (no "version"/"409"/"stale" shown
  to the office); Roman/Urdu use the app's consistent "mehfooz" wording.
- **Filter-duplication fix visible:** exactly one Branch + Date + Show filter in the
  post-save desktop shot (01, the state that used to duplicate) and one at 360 (03);
  02 is scrolled past the filter, so it neither confirms nor contradicts there.
- **Layout / theme / targets:** desktop and 360 have no unmanaged empty space beyond
  the pre-existing sheet shape (status buttons capped `md:max-w-80` inside a wide
  card — unchanged by this slice, sheet is as before); 360 wraps the banners with no
  overflow and the bottom nav intact. Tenant theme is premium and consistent (CG
  monogram, blue sidebar/tabs, soft cards). Touch targets are 44px: status buttons,
  "Times and note" and tabs are `min-h-11`, and the conflict/Show/Save buttons use
  the shared Button default `min-h-11` (`h-auto whitespace-normal` only lets the
  conflict labels wrap taller, never shorter).
- **Minor notes, not blockers:** the 360 shot (03) frames the refusal banners but not
  Bina's conflict card or the Save button (both below the sticky bar fold) — the
  choice at 360 rests on the desktop shot + `grid-cols-2`/`min-h-11` code, so a
  360 conflict-card capture would close the evidence gap; disabled Save is pale
  blue-on-white (readable, clearly disabled). Real-device rendering still unverified.

## Security review (fss-security, reports only) — PASS

- Bypass probes (throwaway PG16 :55577, migrate 0071, dummy data, torn
  down; existing `test_staff_attendance.py` 16 passed + 2 probe tests):
  explicit `null` on a marked person with a changed value → 409, stored
  row/audit untouched; missing `version` → 422 nothing written; wrong
  guesses (0/-1/+1/10^12, and 0 on an unmarked person) → 409; duplicate
  rows (even with the correct version) → 422; other-branch staff id,
  cross-tenant staff id and a random UUID are the identical 422
  "not on this sheet" (no existence oracle); a batch with one stale row
  rolls back the fresh row too (existing test).
- Version is a concurrency token, not authz: it is small, sequential and
  readable via GET by anyone with `staff.view` on the branch, and saving
  needs view+manage scope on that branch (manage-only → 403, existing
  test), so guessing/forging it gains an authorised manager nothing they
  could not save deliberately. Lax pydantic coercion (`true`→1, `"1"`,
  `1.0` accepted as that integer; `1.5` → 422) is the same class — noted
  as a low residual; bounding it like leave.py (`ge=1`) is optional
  hardening, not a bypass.
- Order/no oracle: no-auth 401 and permission 403 precede body
  validation; a cross-tenant manager sending no `version` gets the
  constant schema 422 before the branch 404 — same for any branch id,
  leaks no existence. Past-day office+reason and future-date checks run
  before the version compare (stale past-day save without reason → 422,
  not 409); identical past-day resave without a reason is still refused.
- Note-only change is version-checked (stale → 409, correct → 200 and
  version+1). Identical resave with null/wrong version is a true no-op:
  200 with the sheet the caller may already GET, version/`marked_at`
  frozen, no audit row — nothing overwritten, nothing leaked.
- QR race: scan entry/exit increment `version` without the branch lock,
  but the sheet upsert re-checks `version = excluded.version - 1` (and
  branch) under the row lock, so a scan committing between sheet read
  and write turns the save into 409 + rollback (simulated increment
  probe → 409; concurrent same-version saves → one 200, one 409,
  existing test). Scan-side overwrite rules unchanged, out of scope.
- Refusals leak nothing: 409 body is the static stale string (no name/
  note/status); 422 echoes only the caller's own input. Frontend
  conflict choice cannot force an overwrite: Save stays disabled while
  any typed row's base ≠ fresh version, "Keep my entry" is an explicit
  per-person click that re-bases to the version now shown beside the
  saved entry, "Use saved entry" discards the typed values; untouched
  rows are never sent. Diff secret scan clean; no product code changed
  by this review.

## QA verdict (independent, 2026-12-31): READY FOR OWNER
- Isolated throwaway PG :55542 (0071 + seed, dummy QA branch/staff only,
  Neon/`.env` untouched, torn down; PG 18.6 binaries — the PG16 pgserver
  build on this box lacks `btree_gist`, noted, behaviour unaffected),
  API :8072 + web prod build :3272, city-grammar.
- Backend rerun: staff-attendance + staff-leave + owner-decisions +
  openapi **38 passed** (33 + 5, matches handoff).
- Journey 23/24 scripted checks + 1 visually confirmed (Urdu alert text
  selector artifact; screenshot qa-04 shows the Nastaleeq refusal):
  normal save of two Present (stored v1); typed Leave while another admin
  saved Absent + note via API → stale refusal wording, conflict box shows
  the saved entry, Save disabled until a choice, stored row unchanged
  (Absent + note, v2); "Use saved entry" keeps Absent v2; second conflict
  → "Keep my entry" re-enables Save and saves Leave v3; blind API save
  with `version` missing → 422, nothing written; branch/date filter
  renders once after save and after keep-save; 360 overflow X = 0 (EN and
  Urdu RTL), Urdu stale refusal + conflict choice render in Nastaleeq.
- Screenshots `qa-01..04` in `screenshots/stale-staff-attendance/`, all
  viewed. No defect found; product code unchanged by QA. Residuals as
  above stand. Next: coordinator merge/push; no push from QA.
