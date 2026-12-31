# Staff alerts home when My profile is off (`fix/staff-alerts-profile-off`, local only)

Residual from `staff-alerts-app-off.md`: `staff_profile` flag off OR `students`
module off 404s both My profile routes even with attendance on, so chat-only /
website-only staff had no phone-alerts card home and the chat/website hints +
live-class Manage link pointed at a 404 profile.

## Backend (fss-backend): audit only, no change
- `apps/api/app/staff_alerts.py` is a core router (not in students/attendance
  modules): no `staff_profile` flag or `students` module check anywhere in
  status / subscribe / unsubscribe.
- Subscribe gate is only `push.PUSH_FEATURES` whole (module, flag) pairs
  (attendance/lms/chat/website); caller is staff-linked (`load_own_staff`
  reads the `staff` table directly) or school-wide `website.view`, or a
  login with a phone already registered (status/unsubscribe, never stranded).
- Status `enabled` = may-subscribe-now; unsubscribe reachable with every
  feature off. So the API already serves profile-off staff — no backend
  change, no migration/flag/permission, API tests not run (untouched).

## Frontend (fss-frontend)
- Pure decision logic in `lib/staff/alerts.ts`: `staffAlertsHome({profileEnabled,
  attendanceView})` → `full` when profile unavailable (any attendance.view),
  `app-off` when profile on but teacher area closed, else `none` (no duplicate);
  `staffAlertsHref(base, profileEnabled)` → profile `#phone-alerts` or
  `/home#phone-alerts`.
- `/home` mounts the full `StaffAlerts` card when `staffProfileEnabled(school)`
  is false (turn-on while enabled, turn-off-only when off + phone, hidden
  otherwise — existing `staffAlertsCard` rules), and keeps the app-off
  turn-off-only card when profile is on but no `attendance.view`. One card max.
- Chat hint, website hint and the live-class compact Manage link all route
  through `staffAlertsHref` — `/home#phone-alerts` when profile routes are
  off, profile as today otherwise. All StaffAlerts/hint call sites checked
  (home, live-office, staff-profile page, chat staff, website office).
- No new strings (reuses `al.staff.intro`/`introOff`/`introAppOff`); i18n
  roman+ur 4180/4180. Existing violet-indigo tokens/card, profile dropdown
  untouched; card is the same component already verified at 360px on /home.

## Tests / verification
- Unit: `lib/staff/alerts.test.ts` 15 passed (5 new: home matrix, href matrix,
  full-home status rules); web unit full 90 files / 690 passed.
- `tsc --noEmit` clean; eslint clean on touched files; i18n-diff 100%.
- e2e-api spec 70: new profile-off journey added (chat hint href
  `/home#phone-alerts` → full card turn-on → hint gone → feature-off
  turn-off-only → off → nothing; 360/desktop shots named
  `0{1..4}-staff-profile-off-*`), following the existing 70 patterns,
  restores `staff_profile` in `finally`. NOT run: no isolated PG/API/web
  stack in this worktree (no uv/venv), so e2e + screenshots are unverified —
  QA to run spec 70 on throwaway PG (never Neon) before merge.

## AI fix review
- Root cause, not one case: the card home depended on an unrelated feature
  pair (staff_profile+students); fix keys off that pair's own predicate
  (`staffProfileEnabled`, the exact 404 condition of both profile routes)
  for every module/flag combination, no school/module special case.
- Teammate-approve: yes — two pure helpers with a full unit matrix, one
  mount decision on /home, one href helper shared by hints + Manage.
- Blast radius: /home now does one per-request-cached staff-alerts status
  read for profile-off schools (renders nothing for forbidden/no-phone-off
  logins); profile-on schools byte-identical behaviour; no API, flag,
  permission, migration or copy change. Residual: real-device push and
  the e2e/screenshot run above remain QA items.

## QA (fss-qa, independent, @cefafb3)
- **Verdict: READY FOR OWNER.** No product defects found; not pushed/merged/deployed.
- Isolated throwaway stack only: own portable PG cluster :55441 (fresh
  migrate + seed), generated VAPID (fake push), API :8012 / platform :8013 /
  web prod build :3212; Neon and `.env`/secrets untouched. Stack torn down.
- e2e-api spec 70: **5 passed, 0 failed** (chat-only parent, chat-only
  teacher, app-off parent, app-off staff, new profile-off staff). Profile-off
  journey verified end to end: chat hint href `/home#phone-alerts` → full
  card on /home (exactly one) → turn on (phones 1) → hint gone → feature-off
  turn-off-only → off (phones 0) → no card; `staff_profile` restored.
- Test-only change by QA: added Urdu RTL shot/assertion to the profile-off
  journey (05); no product code touched.
- Screenshots `docs/handoffs/screenshots/staff-alerts-profile-off/` 01–05
  (hint 360, home 360, home desktop 1280, feature-off 360, home 360 Urdu
  RTL) viewed: professional, consistent card, full-width touch target, no
  side scroll/clipping (also asserted in-spec at every shot). Urdu card fully
  Urdu, correct RTL; surrounding /home server strings stay English under
  Urdu locale — pre-existing (noted in staff-alerts-app-off QA), not this slice.
- Unverified: real-device push delivery (fake push manager only, as in prior
  slices); web unit/tsc/i18n counts taken from frontend section, not re-run.
