# Handoff: Teacher + parent home task tiles (easy UX)

Branch `fix/teacher-parent-easy` from develop `4884b99`. Owner: Fatima admin
difficult, everything easy to use/understand, plain words, human behaviour.
Admin dashboard task-first + More tools already live; this slice audits the
teacher and parent landings as the original user.

## Audit (highest friction)
- Teacher home: greeting, then up to four stacked now-and-then link rows
  (leave requests, my leave, my classes, my profile) **above** today's
  sections, pushing marking attendance down. The other daily jobs — write
  today's diary, answer parents, see my timetable — lived only inside
  grouped menu sections (Messages & notices / Classes & study).
- Parent home: today's status/fees/notices/diary already answer the daily
  questions as cards, but the actions a parent came to do were buried:
  message the teacher (menu only), pay fees online (a page deeper in Fees),
  ask for leave (small underlined link inside the attendance card).

## Frontend (backend: no change)
- `lib/home/tasks.ts` (pure): `teacherTasks` / `parentTasks`, same pattern
  as the office `lib/dashboard/tasks.ts`. Each boolean is computed by the
  page from the exact flag + permission checks the target page/menu
  enforces — diary flag/module + `diary.view`/write, chat flag/module +
  `chat.view` (teacher) / `parentChatEnabled` (parent), timetable
  flag/module + `timetable.view`, `onlineFeesEnabled`, leave flag/module +
  attendance module + child attending. No access widening; a tile only
  appears when its door opens.
- `components/task-tiles.tsx`: shared "What do you want to do?" tiles, same
  tile as the office dashboard (min 56px, plain verb, icon chip, neutral
  card; glass stays on floating chrome). Renders nothing when no door open;
  single tile spans full width.
- Teacher home: tiles under the greeting; today's sections next; the
  now-and-then link rows (leave count with waiting pill, my leave, my
  classes, my profile) moved **below** the sections.
- Parent home: tiles after the attendance-today and fees cards (daily
  answers stay first), before announcements; the small underlined
  "Ask for leave" link removed — the tile replaces it under the identical
  condition. Child id kept on message/pay/leave doors (`?child=<id>`).
- i18n: 3 new keys × EN/Roman/Urdu (`home.tasks.teacherMessages`,
  `home.tasks.parentMessage`, `home.tasks.myTimetable`); title, diary,
  pay-online and ask-for-leave reuse existing keys so tile words match the
  page they open. Parity test green.

## Verified
- Web unit full: 101 files / 816 passed (new `lib/home/tasks.test.ts` 4:
  daily order, child doors, flags-off = no tiles). tsc + eslint touched
  clean. `next build` clean.
- Throwaway stack (PG16 :55481, migrations to 0072, seed al-noor, diary/
  chat/timetable/leave/online-fees modules+flags on in throwaway only,
  Neon/`.env` untouched; API :8081, prod web :3281): journey 16/16 —
  teacher tiles exact labels desktop 1440 + 360, diary tile opens
  `/teacher/diary`, Urdu RTL 360 tiles mirrored, parent tiles exact labels
  1440 + 360, leave tile opens the leave form for that child, overflow 0
  everywhere. Screenshots viewed native:
  `screenshots/teacher-parent-easy/` 01 teacher desktop, 02 teacher 360,
  03 teacher Urdu RTL 360, 04 parent desktop, 05 parent 360. Profile pill
  top-right only (mirrored RTL), no help box, no box around school title,
  neutral background hold.
- e2e-api 41 leave spec stays compatible by inspection: "Ask for leave"
  link name unchanged, count 0 when the flag is off (tile gated by
  `leaveEnabled`), visible on parent home when on.

## QA verdict (2027-01-01): SEND BACK — one defect
- **Defect: parent "Message the teacher" tile drops the selected child.**
  `parentTasks` gives pay/leave `?child=<id>` but message is bare
  `/parent/chat` (`lib/home/tasks.ts`). `/parent/chat` resolves a missing
  child via `pickChild` → **first child** (`lib/parent/views.ts:14`), so a
  2+ child parent viewing child B (screenshot 04/05 seed has Bilal + Maryam)
  taps Message and lands on child A's teachers/conversations — can message
  about the wrong child. Fix: `/parent/chat?child=${childId}` + update the
  slice test that asserts the bare href. Evidence: QA probe
  `lib/home/tasks.qa-probe.test.ts` — 4/5 pass, child-preservation fails
  exactly on `/parent/chat` vs `/parent/chat?child=kid-2`.
- Everything else verified independently: teacher diary/messages/timetable
  + parent message/pay/leave tiles, order and hrefs; all 8+8 access
  combinations exact; flag-off OR module-off hides each door at the same
  flag functions the target pages `notFound()` on (diary/chat/timetable/
  parent-chat+portal/online-fees/leave both-flags+attendance); teacher
  permission guards match page/menu (diary.view-or-write, chat.view,
  timetable.view); leave tile hidden for non-active child (same as the
  replaced link); no dead-end routes; tile label keys non-empty
  EN/Roman/Urdu; screenshots 01–05 viewed native (desktop 1440 + 360 +
  Urdu RTL, plain verbs, rare teacher links below sections, parent tiles
  after today/fees, no visible overflow, profile pill top-right).
- Tests: full web unit 101 files / 816 passed (probe excluded), relevant
  subset (home/i18n/views/flag-routes/nav/plain-labels) 71 passed; probe
  4 passed / 1 failed (the defect above). No live journey re-run (no deps/
  stack in this clone; unit + probe + screenshot + guard inspection used).
- Next: frontend one-line href fix + slice-test update, probe must go
  5/5, then QA re-check; security/UI-UX + owner phone test still owed.
  No merge/push by QA.

## Frontend fix (2027-01-01): QA SEND BACK resolved
- `parentTasks` message href is now `/parent/chat?child=${childId}`
  (`lib/home/tasks.ts`), same child-preservation as pay/leave, so a
  multi-child parent stays on the selected child instead of `pickChild`
  falling back to the first child. Slice test updated to assert
  `/parent/chat?child=child-1`.
- Verified: QA probe `lib/home/tasks.qa-probe.test.ts` **5/5**, slice
  test 4/4, full web unit **102 files / 821 passed**, tsc + eslint
  (touched files) clean. No other code touched.
- Next: QA re-check, then security/UI-UX + owner phone test, then
  coordinator merge/push. No merge/push by this agent.

## Residuals
- QA re-check READY + security PASS + UI/UX PASS (2027-01-01, above);
  owner real-phone test still owed before merge. No merge/push by
  these agents.
- Parent admission-number/campus block still leads the home (identity, not
  action) — left for a later slice, not silently changed here.

## QA re-check (2027-01-01): READY FOR OWNER (security/UI-UX next)
- SEND BACK defect fixed at `cc52184`: message tile href
  `/parent/chat?child=${childId}`; `/parent/chat` passes `q.child` to
  `ParentChatPage` → `loadChild`/`pickChild` now resolves the selected
  child, first-child fallback only when missing/unknown.
- Independently re-ran in this clone (deps borrowed from main clone,
  Abdul-approved cloned-code run): QA probe
  `lib/home/tasks.qa-probe.test.ts` **5/5** (8+8 gating combos,
  flag/module-off, child-preservation on message/pay/leave, i18n
  EN/Roman/Urdu), slice test 4/4, full web unit **102 files / 821
  passed**, eslint touched files clean. Full `tsc` not clean in this
  clone only because borrowed `node_modules` resolves `@fss/api-client`
  to the main clone's older generated types (344 errors, none in touched
  files); frontend's clean tsc at `cc52184` stands.
- No other defect found. Next: security, then UI/UX, then owner phone
  test + coordinator merge/push. No merge/push by QA.

## Security verdict (2027-01-01): PASS — no access widening
- Diff `4884b99..cc52184` is web-only: no API/backend/route/action/
  migration change; tiles are plain links, labels are static i18n keys,
  no user data rendered, no HTML-injection sinks in touched files.
- Every tile gate is equal to or narrower than its target page/menu:
  teacher diary `diaryEnabled && (diary.view || diary.write/manage)` =
  teacher diary `NoAccess` guard; teacher messages `chatEnabled &&
  chat.view` (page is flag-only, API enforces chat permissions — tile
  narrower, matches menu); timetable `timetableEnabled &&
  timetable.view` = teacher timetable guard; parent message
  `parentChatEnabled` = `/parent/chat` `notFound()` guard; pay
  `onlineFeesEnabled` = online-fees page guard; leave `leaveEnabled &&
  attendance module && child active` is narrower than the leave page
  and identical to the replaced underlined link's condition.
- `?child=` cannot cross parents: `child.id` comes server-side from
  `loadChild` over the signed-in parent's own children (`getChildren`,
  API-scoped); a tampered/unknown id falls back via `pickChild` to the
  parent's first own child. The id already appears in home
  switch/history/pay/leave URLs — no new identifier exposure. The
  `cc52184` fix removes the wrong-child messaging risk.
- Next: UI/UX, then owner phone test + coordinator merge/push.
  No merge/push by security.

## UI/UX verdict (2027-01-01): PASS
- Screenshots 01–05 viewed native. Teacher 1440: greeting → "What do
  you want to do?" 3 plain-verb tiles (Write today's diary / Messages
  from parents / See my timetable) → today's section → Leave requests
  below sections; rare links no longer push marking down. Teacher 360:
  2+1 tiles, labels wrap but stay readable, no overflow, bottom nav +
  profile pill top-right hold.
- Urdu RTL 360: fully mirrored (diary tile first from the right,
  profile pill mirrored, bottom nav mirrored), Nastaleeq labels
  readable with roomy line-height, no clipping/overflow.
- Parent 1440 + 360: child switch + identity, Attendance today and
  Fees daily answers first, then Message the teacher / Pay fees online
  / Ask for leave tiles, then announcements/diary/timetable. Plain
  verbs match target-page words; tiles min 56px, icon chip + arrow,
  neutral card on neutral background, glass floating-only, no help
  box, no box around school title.
- Residual non-blocking: parent desktop content column is narrow
  (pre-existing layout, large empty right side) so tile labels wrap to
  3 lines at 1440 — readable, not introduced by this slice; parent
  admission/campus block still leads (already recorded below).
- Next: owner real-phone test, then coordinator merge/push.
  No merge/push by UI/UX.
