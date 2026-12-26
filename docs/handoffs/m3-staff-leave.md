# Handoff: M3 staff leave requests

- **Milestone:** Phase 1 · M3 (attendance)
- **Branch:** feature/m3-staff-leave (stacked on feature/m3-offline-attendance `f085ece`, migration head 0024; this slice is 0025). Not merged, not pushed.
- **Feature flag:** new `staff_leave` (starts off for all schools); also needs module `attendance`. Flag off = leave endpoints 403 and the staff sheet is exactly as today.
- **Goal (one line):** a staff member asks for leave from their own login, the office/principal approves or rejects it, and the staff attendance sheet starts them On Leave on those days.
- **Status:** backend ☑ · frontend ☑ · pwa-mobile ☑ · security ☑ · qa ☑ · owner ☐

## Scope (lead, 2026-12-26; PLAN.md M3 "leave applications", docs/ATTENDANCE.md 2-3; mirrors m3-leave-requests)
**Staff member (own linked, active staff record only; no staff record = 403):**
1. Applies for own leave: first and last day, reason (3-500 characters). From 3 days back (sick today or yesterday) to 60 days ahead, at most 30 days, not before their joining date. Two waiting or approved requests of one person never overlap.
2. Sees own requests with status: waiting, approved, rejected (with the school's note), withdrawn. May withdraw a waiting one, and an approved one until its first day (inclusive).

**Office / principal (`staff.view` reads its branches, `staff.manage` decides in its branches — same permissions as the staff sheet):**
3. A list "Staff leave requests", waiting first, with a waiting count; filter by status; person, employee no, designation, branch, days, reason, when asked. Approve, or reject with a required note the staff member will see. A decision can be changed until the last day has passed; a first decision is still allowed after it (sick yesterday). Two people deciding at once: the second is told (version), nothing overwritten silently.
4. Nobody decides their own request (403), even an admin/principal; a colleague must decide. Another branch's request is 404.

**Staff attendance sheet:**
5. On a day covered by approved leave an unmarked person carries `leave: "approved"` so the sheet pre-selects On Leave (LV); the office still saves and may choose otherwise — nothing is written without a person (R7.4, same as student leave). Marks already saved are never changed by a decision; a differing saved mark plus `leave: "approved"` is the hint to correct it.
6. A waiting request shows as `leave: "pending"` (hint only), and only to a viewer who may see that person's requests (`staff.view` in their current branch).

**Rules**
- Reason and note are private: only the staff member and `staff.view`/`staff.manage` holders in their branch see them; never in logs or CSV. The staff member sees the decision and note, not who decided.
- The person's current branch decides who handles the request. Inactive staff: requests are read only (no apply/withdraw/decide).
- Bounded: at most 5 waiting requests per person and 10 new ones per login per day; lists are paged. Overlap and double decisions are stopped by the database, not only by a check first.
- New table: tenant_id, RLS enable + force, composite keys, audit columns + trigger; leak test entry.

**Out of scope:** salary deduction, sandwich-day calculation, leave balances, notifications, attachments, half-day leave, applying on someone else's behalf, holidays calendar.

**Conservative choices for the owner to confirm:** (a) same date window as student leave (-3..+60 days, max 30) but no academic-session bound (staff work between sessions); (b) decider is `staff.manage` in the person's branch (principal/admin hold it; a teacher does not, so teachers cannot decide colleagues' leave); (c) approval does not write attendance rows — the sheet pre-selects LV and the office saves, exactly like student leave; (d) no notification to anyone; (e) an approved leave can be withdrawn up to and including its first day.

## Backend
**Verdict: done, ready for frontend.** Migration 0025 applied locally (down/up checked), flag `staff_leave` off, no pilot rows, demo schools untouched. Not pushed.

**Flags/permissions:** `staff_leave` + module `attendance` (either off = 403, sheet `leave` null). No new permission. Own routes need a linked staff record (`require_staff` in `core/rbac.py`, mirror of `require_parent`; route-coverage test accepts `staff_only`). Office list `staff.view`, decide `staff.manage`, both branch-scoped to the person's current branch.
**Mine** (`/api/v1/attendance/staff/my-leave-requests`; own staff record else 403; no-store)
- `GET ?page&page_size(20, max 50)` -> `{today, can_request, earliest|null, latest|null, max_days, items:[Mine], total, page, page_size}`, newest first
- `POST {from_date, to_date, reason}` -> 201 Mine; 422 dates/reason; 409 overlap, 5 waiting, inactive; 429 10 a day
- `POST /{request_id}/withdraw` -> Mine (safe to repeat); 404 not yours; 409 too late/inactive
- Mine = `{id, from_date, to_date, days, reason, status, note|null, asked_at, decided_at|null, can_withdraw}`
**Office** (`/api/v1/attendance/staff/leave-requests`)
- `GET ?status&page&page_size(50, max 200)` (`staff.view`) -> `{today, waiting, items:[Req], total, page, page_size}`; waiting first (oldest first). Badge: `waiting` (any filter).
- `PUT /{request_id}/decision {decision: approved|rejected, note?, version}` (`staff.manage`) -> Req; 403 own request; 404 other branch/school; 409 stale/withdrawn/passed/inactive/overlap (show `detail`, reload); 422 reject without note
- Req = `{id, staff_id, employee_no, name, designation|null, branch_id, from_date, to_date, days, reason, status, note, asked_at, decided_at, version, own_request, can_decide}`
**Sheet:** `GET /attendance/staff/sheet` rows gain `leave: "approved"|"pending"|null`; `status` untouched, saving unchanged. Status values: pending|approved|rejected|withdrawn.

**Frontend:** pre-select LV when `status == null && leave == "approved"` (mark "approved leave"); hint when `status != null && status != "LV" && leave == "approved"`; `leave == "pending"` = "asked for leave" only. Own page for any staff login (teacher/accountant/principal); office list where staff attendance lives, waiting count as badge. Use `can_*`/`earliest`/`latest`/`waiting`, not own date maths. Flag off = no links/cards, routes 404 in UI (API 403). Generated client already updated (`packages/api-client`).
**Files:** migration `0025_staff_leave.py` (`staff_leave_requests`, exclusion constraint, flag), new `modules/attendance/staff_leave.py`, `staff.py` (sheet `leave`), `records.py` (flag name), attendance `__init__`, `core/rbac.py` (`require_staff`), `tests/test_staff_leave.py` (13 tests), conftest cleanup, isolation leak entry, route-coverage test, api-client.
**Run:** `make migrate`, turn `staff_leave` on for a pilot school (module `attendance` on), `make test-api`. No seed data added.
**Tests:** new 13 passed; subset staff-leave+staff-attendance+attendance+student-leave+isolation+roles+openapi+flags 116 passed; ruff, format, mypy clean. Full API suite not run (QA step).
**Security, look at:** `require_staff`/`staff_only` route gate; scoping SQL in `staff_leave.py` (`_SCOPED`); self-decision check (`_own_request`: staff link or creator); app may UPDATE only status/note/version, no DELETE; reason/note copied into `audit_log` (app cannot read it); pending sheet hint filtered by viewer's branch scope.
**Known gaps:** approval writes no attendance row (by design, scope 5) so reports count LV only after the sheet is saved; no notification; a login unlinked from its staff record can no longer withdraw; decider name not shown to the staff member.

## Frontend
**Verdict: done.** Mirrors student leave (parent ask + school list) and the staff sheet; flag off = no links/cards and all three routes 404 (`staffLeaveEnabled` = flag `staff_leave` + module `attendance`, `lib/staff-leave/flags.ts`, same pattern as `leaveEnabled`).
**Routes:** `/teacher/my-leave` + `/admin/my-leave` (shared `components/staff-leave/my-leave-page.tsx`; teachers use the first, principal/accountant/admin the second via `/home`), office `/admin/attendance/staff/leave` (static segment wins over `[staffId]`, like `report`).
**Entry links (flag-gated):** teacher home + `/home` "My leave" (`MyLeaveLink` probes `my-leave-requests?page_size=1` and hides itself on 403, so unlinked logins see nothing; direct URL shows a not-linked card); staff sheet page "Staff leave requests" row with waiting badge (`StaffLeaveCount`, hides on 403).
**My leave:** apply form (from/to/reason; min/max from API `earliest`/`latest`, `max_days`, shown only when `can_request`, else cannot-ask card), own list with status pill, reason, school note, asked/answered times, withdraw (two-tap confirm) when `can_withdraw`, paging. Errors mapped in `lib/staff-leave/rules.ts` (overlap/waiting/cannot/range/day-limit/too-late/lost), new `slv.*` strings, generic `lv.*` reused.
**Office:** waiting count + status filter chips + paging; card = name, employee no · designation · branch name (via `staffBranches` map, omitted if unknown), days, reason, note, times. Approve / reject-with-required-note (note worded for the staff member), change-decision buttons like student leave, own request shows "someone else has to decide" and never buttons (`decideOpen`: `can_decide && !own_request && !stale`), passed-last-day hint. 409/403/404 refusals show the mapped detail next to the card with a Reload button when stale (`staffDecideError`); success banner stays after the card leaves the filter.
**Sheet:** `lib/staff-attendance/sheet.ts` — unmarked + `leave:"approved"` preselects LV and counts unsaved, so Save writes it (untouched row sends its own version; typed rows keep their base version, conflict flow unchanged); office may tap otherwise; All-present keeps LV. Shared `LeaveHint` (moved to `components/roll-call/leave-bits.tsx`, student sheet unchanged): "Approved leave" pill, warning when a saved mark differs, "Asked for leave (waiting)" for pending; shown in editable and read-only lists, `aria-describedby` on the status group. `leave:null` (flag off) = exactly as before.
**Actions:** `lib/staff-leave/actions.ts` mirrors `lib/leave/actions.ts` (guard, lost-connection wording, revalidate my-leave + `/admin/attendance` layout on decide). `noteSchema` gained an optional empty-note key.
**Tests:** new `lib/staff-leave/rules.test.ts` (4) + preselect case in `lib/staff-attendance/sheet.test.ts`; full web vitest 40 files / 257 tests pass, `pnpm typecheck` and `pnpm lint` clean, `pnpm build` clean (all 3 routes in manifest). Flag left off, no demo data touched.
**Open locally:** turn `staff_leave` on for a pilot school (module `attendance` on), sign in as a linked teacher → My leave; as principal → staff sheet → Staff leave requests; approve, then open that day's staff sheet (LV preselected, Save writes it).

## PWA / Mobile
**Verdict: PASS (code-level; real-device/browser check is the QA/screenshots step — no live browser in this step).**
**360px reasoning:** all screens reuse the student-leave/staff-sheet layouts already checked at 360px: single column, `max-w-md`/`max-w-2xl`, `[overflow-wrap:anywhere]`, `min-w-0` + `break-words` on names/reasons, wrapping filter chips and status pills, full-width 44px+ tap targets (RowLink, buttons, date inputs), approve/reject as `flex-1` pair that wraps, sticky success/error banner above the bottom edge. Sheet hint sits under the name inside the existing row; status grid unchanged (5 columns). No horizontal scroll introduced; no fixed widths.
**Checked by:** unit tests above + build; layout classes audited against the mirrored screens. Not checked: real 360px rendering, date-picker behaviour, long Urdu reason/note wrapping, screenshots — QA to capture my-leave, office list (waiting + own-request), and sheet LV preselect at 360px with the flag on for a pilot school.

## Security
**Verdict: PASS** (one medium found and fixed in this step; re-check not needed, QA next).
**Fixed — Medium:** reason/note were copied unredacted into append-only, platform-visible
`audit_log` (scope: never in logs; often medical, cannot be erased). `0025_staff_leave.py`
now recreates the audit trigger as `audit_log_row('tenant_id', 'reason,note')` (status,
dates, actor still audited); new test `test_reason_and_note_never_reach_the_audit_log`.
Migration re-run down/up locally (0 rows). Student leave (0023) has the same exposure —
owner decision, separate slice (needs a new migration; old audit rows keep their copies).
**Verified by running:** `test_staff_leave.py` 14 passed (incl. flag-off 403 + sheet
`leave:null`, self-decision 403, branch 404, cross-tenant 404/empty, inactive read-only,
no-DELETE/column-UPDATE grant test, no-store headers); isolation leak + forced-RLS tests
2 passed; route-coverage test passed (`staff_only` accepted like `parent_only`); web
staff-leave/sheet vitest 12 passed. Live DB catalog: RLS enable+force, `fss_app` UPDATE
only (status, note, version), no DELETE.
**Checked in code:** composite PK/FK `(tenant_id, staff_id)`, exclusion constraint stops
overlap at the DB; `require_staff` = linked record in this school (RLS-scoped, unique
`staff_user_key`), no record 403, any role; office list `staff.view` / decide
`staff.manage` branch-scoped to the person's current branch, cross-branch/school 404;
own-request blocked by staff link or creator, even admin/principal; flag `staff_leave`
+ module `attendance` both required (API 403, sheet null, UI routes 404, links gated);
5 waiting / 10 per day / -3..+60 / max 30 / version + advisory locks (access reloaded
after the lock); reason/note 3-500/1-500, NUL and lone surrogates 422 not 500; pending
sheet hint only for `staff.view` in the person's current branch; decider name never
returned; frontend actions guarded, reason/note rendered as escaped text (`<bdi>`, no
raw HTML), own-request decide buttons absent (`decideOpen`), entry probes return only a
link/count and hide on 403.
**Residual lows for the owner:** (1) a decider whose own staff record is inactive but who
keeps `staff.manage` can still decide (roles govern, like the sheet; admin with no record
decides by design) — confirm or disable the login when marking inactive. (2) Entry-link
probes show the link on a server error (flag on only; no data). (3) Same person with a
second, unlinked login could decide their own request — identity is the login.

## QA
**Verdict: READY FOR OWNER** (one crash found live and fixed in QA, below; not merged/pushed).
**Tests:** full API `uv run pytest -q` (local-test env) **412 passed**; web vitest **40 files /
257 passed**, typecheck + lint clean; API ruff + format clean, mypy clean (135 files) after fix 2.
**Bugs found & fixed in QA:** (1) Staff sheet crashed ("Something went wrong") whenever approved
leave preselected LV: `isConflict` read `edits[staff_id].base` with no typed edit. Guarded +
regression assertion (`3d7e4bb`). (2) mypy 3 errors, variable reuse in the audit-redaction test
(`41bedb3`). Pre-existing, not fixed: duplicate React key warning on the staff sheet (25 Dec code,
dev overlay only).
**Live flow** (local stack restarted on this branch; `staff_leave` pilot al-noor only, then off;
leave date = today 26 Dec because the sheet refuses future dates): teacher (Nadia Iqbal) home →
My leave → applied → Waiting; principal → Staff leave requests "1 waiting" → reject without note
blocked ("Write a note…") → Approve → "Approved: Nadia Iqbal"; staff sheet LV preselected
(aria-pressed) + "Approved leave" + "Save changes (1)" → Save → DB row `LV`, leave `approved`.
Principal has no staff record, so own-request decide is N/A live (API test covers 403).
**Flag off:** both leave routes show "Page not found" (HTTP 200 soft-404 in Next dev), My leave /
Staff leave requests links hidden, sheet shows no leave hint and the saved LV was unchanged.
**Screenshots:** `~/workspace/AR-LMS-v2-screenshots/m3-staff-leave/` 01 login, 02 teacher home
My-leave link, 03 apply form, 04 pending, 05 office list (1 waiting), 06 approved, 07 sheet LV
preselected, 08 sheet saved, 09 my-leave 360px, 10 office list 360px (390×844 unless 360;
360 scrollWidth = 360, no horizontal scroll; key shots viewed).
**Cleanup verified by query:** flag stage `off`, pilot rows 0, al-noor leave requests 0, Nadia
attendance today 0, teacher must-change-password restored `true` (password never changed).
Audit rows from the QA runs remain (append-only; reason/note redacted): 11 leave + 4 attendance.
**Not tested:** real device/PWA install, Urdu/long-text wrapping, withdraw + change-decision +
pending-hint live (unit/API covered), production build.
**Owner try:** turn `staff_leave` pilot on for al-noor, teacher login → My leave (apply for
today), principal → Attendance → Staff → Staff leave requests → Approve → staff sheet shows LV
preselected → Save. Turn the flag off after.
