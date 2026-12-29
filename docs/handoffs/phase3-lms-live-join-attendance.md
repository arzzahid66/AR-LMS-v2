# Handoff: Phase 3 LMS live-class join attendance

- **Milestone:** Phase 3, next slice after neutral-bg (develop d9062de local / 7d9fbcd remote)
- **Branch:** `feature/lms-live-join-attendance` in clone `~/workspace/AR-LMS-v2-livejoin`
- **Chosen gap:** join attendance (NOT recurring — recurring changes create/edit/cancel
  series semantics, a bigger risk; join attendance is one table + two POSTs + one GET)
- **Feature flag:** unchanged — module `lms` + flag `lms_live_classes`, still OFF everywhere.
  No new flag/permission (lms.view/write/manage + parent_portal as before).
- **Goal (one line):** when a parent/student taps Join inside the join window, the tap is
  recorded per student, and the host teacher/office can see who joined and who has not.
- **Honest scope:** this records the Join tap in our app, not presence inside Meet/Zoom
  (no provider API). Copy says "tapped Join", never "attended the meeting".
  Out: recurring, reminders, late/leave times, provider webhooks, exports.
- **Status:** backend ☑ · frontend ☑ · pwa-mobile ☑ · security ☑ · qa ☑ · merge/push/Neon/live: see PROGRESS

## Spec

- Migration `0058` (revises `0057`; drafted as 0057, renumbered on merge — background-image slice took 0057): `live_class_joins` — tenant_id, composite PK/FKs
  (session, student), RLS enable+force, audit cols/triggers, unique
  `(tenant_id, session_id, student_id)`, `first_joined_at`, `last_joined_at`,
  `join_count > 0`, `joined_via IN ('parent','student')`, no DELETE grant,
  column-UPDATE only (first/last/count/via). No meeting link stored.
- `POST /api/v1/parent/children/{student_id}/live-classes/{session_id}/join`
  (guardian link) and `POST /api/v1/lms/my-live-classes/{session_id}/join` (student):
  only own current section, only inside join window (15 min before → end, not cancelled);
  outside window 409, other section/stranger 404. Records/upserts the tap
  (repeat taps <30s apart do not inflate count/audit) and returns the meeting link +
  first/last/count. GET list behaviour unchanged (link still window-only).
- `GET /api/v1/lms/live-classes/{session_id}/attendance`: host teacher or office only
  (view-only/other teacher/far branch = 404). Roster = current enrolled active students
  of the section ∪ anyone who joined; each with joined flag, first/last, tap count.
- `LiveClassOut` gains `joined_count`, `roster_count`, `my_first_joined_at`,
  `my_join_count` (family lists fill my_*; staff lists leave them empty).
- UI: parent Join button records then opens the meeting in a new tab (popup-blocked
  fallback link shown), card shows "Joined at …" after; staff row shows
  "Who joined (x of y)" → `?attendance=<id>` panel with joined/not-joined lists.
  Desktop 1440 + mobile 360, neutral bg, 44px targets, i18n EN/Roman/Urdu 100%.
- Tests: API join window/section/stranger/repeat-tap/attendance scope/leak row;
  web unit rules; e2e-api 69 extended; screenshots 1440+360 visually inspected.

## Backend (2026-12-29)
- Migration 0058 as specced; scratch upgrade + downgrade 0056 → upgrade verified on
  isolated `fss_livejoin` (Postgres 16). Grants checked in DB: fss_app SELECT/INSERT +
  column-UPDATE only, no DELETE; RLS enabled+forced; flag still off, 0 pilots.
- `record_join` (live.py): own-section + window checks, advisory lock per
  student+session, 30s tap dedupe, upsert. Parent + student POSTs return link.
  Attendance GET host/office only (view-only/other teacher/far branch/accountant 404/403).
- Tests: test_lms_live 6 (1 new: early 409 no link, parent tap, repeat-tap dedupe,
  student tap, stranger/other-section 404, counts/my_*, roster scope, cancelled 409,
  cross-school), leak row in test_tenant_isolation, conftest teardown. OpenAPI+TS regen.

## Frontend (2026-12-29)
- Parent Join is now a button: opens blank tab on tap, server action records the tap,
  tab navigates to meeting; popup-blocked fallback link; plain error on closed window/
  offline; card shows "✓ Joined at …" (+ tap count) and the tells-the-teacher note.
- Staff row: "Who joined · x of y joined" toggle → `?attendance=<id>` roster panel
  (joined first with time, not-joined below, honest tapped-Join hint); visible after
  the class ends too (canSeeLiveAttendance, unit-tested). Roster rows stack on phones
  (visual QA caught per-letter name wrap at 360, fixed).
- i18n 13 keys EN/Roman/Urdu, diff 4110/4110 = 100%. SW tests: join POSTs, attendance
  GET and `?attendance=` page never cached. tsc/eslint clean, next build clean.
- Web unit 85 files/651 passed. E2E-api 69: 4 passed (flag off; office schedule →
  parent no-join-early → tap Join records + popup to meeting + Joined line → office
  roster 1 of 8 → cancel; teacher own; accountant none; flag off). Screenshots 01–10
  in `~/workspace/AR-LMS-v2-screenshots/phase3-lms-live-join-attendance/`, visually
  checked 360 + 1440, 0px side scroll; cleanup flag off/0 pilots/0 joins/0 sessions.

## Security (2026-12-29)
- PASS. Checked: guardian link + own-section only, window enforced server-side (409,
  no link in body), cancelled never joinable, roster names host/office only, RLS forced
  + composite FKs + leak row, no DELETE, meeting link never stored in joins/audit,
  no-store answers, SW never caches join/attendance, tap dedupe + advisory lock.
- Residuals: tap ≠ presence in meeting (copy says so); link is still a bearer secret
  once revealed (school's Meet/Zoom waiting room is the real gate); no rate limit
  beyond 30s dedupe; family list shows aggregate joined/roster counts (no names).

## QA (2026-12-29)
- Counts/merge/push/Neon/live: see PROGRESS.md entry (kept there so this file stays true).
- Owner pilot unchanged: module `lms` on + flag `lms_live_classes` pilot one school
  (parents also need `parent_portal`); join attendance then works with no extra switch.
