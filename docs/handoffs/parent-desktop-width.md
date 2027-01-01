# Handoff: Parent desktop width (easy UX)

Branch `fix/parent-desktop-width` from develop `fab8e73`. Owner: everything
easy to use/understand, no unmanaged empty space. Closes the residual in
`teacher-parent-easy.md` / `parent-home-easy.md`: every parent page capped
`max-w-md` (448px) even on desktop 1440, huge empty right side, task-tile
labels wrapping.

## Audit (root cause)
- The phone column was copied per page (`flex max-w-md flex-col`) in home,
  more, attendance, fees, challan, leave, announcements, diary, online fees
  and the layout off-screen; other parent pages (exams, certificates,
  syllabus, namaz, AI tutor, lessons, quizzes) were uncapped full-main-width.
  No shared width, so pages disagreed with each other too.
- Chat (two panes), timetable (week grid) and live classes (video measure,
  `max-w-3xl`) are deliberately wider and keep their own width.

## Frontend (backend: no change)
- One shared measure in `lib/parent/shell.ts`: `PARENT_SHELL` /
  `PARENT_GRID` = `w-full max-w-5xl` (1024px). At 360px the cap never binds,
  so phone single column + bottom bar are unchanged; tablet fills its
  content width; desktop stops at a readable measure. Guard test
  `lib/parent/shell.test.ts` (3) pins the measure and that every parent
  page uses it with no copied `max-w-md` left.
- Desktop pairing (`lg:grid-cols-2`, DOM/reading order unchanged): home
  today|fees, announcements|diary, timetable|exams, identity/tiles/details
  full width, card buttons pinned to card bottom when paired; fees
  summary|challans with payments paired below; challan summary|lines;
  leave form|requests; More menu rows + install/alerts/signed-in paired;
  announcements/diary cards paired; pay-online accounts paired, form beside
  my-payments.
- Attendance: calendar column capped `28rem` beside the totals on desktop,
  so square day cells stay ~61px (the `parent-attendance.tsx` ballooning
  concern; its mock calendar card keeps `max-w-md`). Leave button no longer
  full-width on desktop. Offline banner and mobile timetable list on the
  same measure. Mock-mode parent pages capped to the same measure.
- `PageHeader` / `ChildSwitch` / `TaskTiles` gained an optional `className`
  (grid span only). No API, permission, flag, route or string change; i18n
  untouched (parity test in the full run).

## Verified
- Web unit full: **104 files / 826 passed** (was 103/823; +1 file, +3
  tests). tsc + eslint (touched) clean. `next build` clean.
- Throwaway stack (own PG16 :55501, migrations to 0072, seed al-noor, 14
  modules + 32 flags on in throwaway DB only, Neon/`.env` untouched, torn
  down after; API :8091, prod web :3291): parent journey **17/17** —
  desktop 1440 home today|fees side by side (500px cards), tile 336px label
  one line, fees summary|challans, calendar cell 61px with totals beside
  it, leave/more/online-fees/announcements overflowX = 0; mobile 360
  single column 328px; Urdu RTL 360 `dir=rtl` overflow 0; tablet 768
  single column 512px overflow 0.
- Screenshots viewed native: `screenshots/parent-desktop-width/` 01 home,
  02 fees, 03 attendance, 04 leave, 05 more, 06 online fees,
  07 announcements (all desktop 1440), 08 home 360, 09 home Urdu RTL 360,
  10 home tablet 768. Balanced two-column cards, no empty right side,
  profile pill top-right (mirrored RTL), no help box, no box around school
  title. Seed data only.

## Residuals / next
- QA / security / UI-UX review, then coordinator merge to `develop`,
  snapshot-push, live verify. Owner real-phone + desktop test still owed.
- Fees summary card top-aligns beside a taller challans column (grid
  whitespace under it, by design over a stretched empty card).
- Chat/timetable/live-classes keep their wider deliberate widths.

## QA (independent, 2027-01-01) — READY FOR OWNER
- Scope: diff vs develop `fab8e73` read in full — class/wrapper/span changes
  only; same i18n keys moved, no API/auth/permission/flag/route/string
  change. DOM/reading order unchanged (grid auto-flow = DOM order; RTL
  mirrors visually only). Only remaining parent `max-w-md` is the deliberate
  mock attendance calendar card; chat/timetable/live-classes keep wider
  widths; no uncapped parent page left.
- Re-ran: web unit **104 files / 826 passed**, tsc clean, eslint (28 touched
  files) clean, own `next build` clean.
- Screenshots 01–10 viewed native: desktop 1440 paired cards (home
  today|fees, announcements|diary, timetable|exams; fees summary|challans,
  payments paired; leave form|requests; More rows paired), tile labels one
  line, attendance calendar capped with totals beside it (cells not
  ballooning), empty states (no announcements/diary/exams/fees/leave
  requests) paired cleanly; mobile 360 + Urdu RTL 360 single column with
  bottom bar; tablet 768 single column filling content width.
- Own journey (mock-mode prod build, port 3299, no DB/Neon/`.env`, torn
  down): parent home/attendance/fees/more at 1440/768/360 — shell
  1024/512/328px, overflowX = 0 everywhere, bottom bar mobile-only, mock
  calendar card stays 448px on desktop. API-mode pages rely on frontend
  throwaway journey 17/17 + screenshots above (not re-run).
- Probe added: mock-mode parent pages hard-code `max-w-5xl` instead of
  importing `PARENT_SHELL`, invisible to the shell guard — pinned in
  `lib/parent/shell.test.ts` (now 4 tests, passing).
- Non-blocking notes: attendance leave button is `sm:self-start` (tablet
  too, harmless); an odd unpaired card (module off) leaves an empty grid
  cell beside it; More signed-in card stretches to its pair's height.

## Security (independent, 2027-01-01) — PASS
- No access widening. Diff vs `fab8e73` is `apps/web` class/wrapper/span
  only (+ shell constants/test, docs, screenshots); no API, route, flag,
  permission, locale or string file touched. Added imports are only
  `@/lib/parent/shell` and `cn`; no new fetch/endpoint/data call (fetch
  call sites identical in all 28 touched app files).
- Guards unchanged: scripted before/after comparison of every
  flag/module/permission/`isApiMode`/`can_request` line in the touched
  files — 0 files differ. The only conditional lines in the diff
  (`parentPwaEnabled`, `pages > 1`, accounts empty-state) are re-indented
  inside new grid wrappers with identical conditions; layout off-screen
  (`flagRouteOpen` portal/module-off card) only widened, still rendered
  instead of children. No page/card/link becomes visible or reachable
  that wasn't: no `hidden`/display toggle added or removed (timetable
  mobile list keeps `md:hidden`; `lg:` classes are grid/span/align only),
  and previously uncapped pages are now capped at `max-w-5xl` (narrower).
- Child scoping preserved: every `href`/`path`/`navHref` target in the
  touched files is byte-identical before/after (0 files differ), including
  all `?child=${child.id}` / `?child=${childId}` links, `ChildSwitch`
  paths and pagination `to()`; `loadChild`/`parentUser` untouched.
- No new data exposure in the wider layout: same fields rendered, no
  truncation/clamp removed, `[overflow-wrap:anywhere]` kept in the shell;
  paired cards show the same already-fetched child data side by side.
  `PageHeader`/`ChildSwitch`/`TaskTiles` new optional `className` is fed
  only internal `lg:col-span-2` literals — no user input reaches it.
- i18n: `t("…")` key set identical before/after in every touched file; no
  `dangerouslySetInnerHTML`/`innerHTML` anywhere in the diff.
- Mock/API separation intact: mock pages (`parent-home/fees/attendance`)
  gained only a width class, no data/import change; API components import
  nothing from mocks; `isApiMode` routing untouched.
- Re-ran `lib/parent/shell.test.ts`: 4/4 passed. No findings.

## UI/UX (independent, 2027-01-01) — PASS
- Screenshots 01–10 viewed native. Desktop 1440: empty right side gone —
  content fills the 1024px measure beside the sidebar on every page;
  home today|fees, announcements|diary, timetable|exams pair evenly with
  card buttons bottom-aligned, task tiles one line ("Message the teacher"
  / "Pay fees online" / "Ask for leave"), identity/details full width.
  Fees summary|challans + payments paired, leave form|requests, More
  menu rows paired, online-fees/announcements empty states full measure.
  Hierarchy clear (page title → child switch → cards), type scale and
  8pt spacing consistent, neutral background, tenant accent only,
  professional not cartoon; profile pill top-right only, no Need-help
  box, no box around school title.
- Attendance 1440: calendar capped beside totals, day cells normal size
  (not ballooned), chips readable; "Ask for leave" compact, not stretched.
- Mobile 360 unchanged: single column, large touch targets (child pills,
  full-width card buttons, tiles), bottom bar Home/Diary/Fees/Messages/
  More with icon+label, active state clear. Tablet 768: sidebar + single
  column fills content width, no overflow. Urdu RTL 360: fully mirrored
  (profile pill top-left, child switch and bottom bar start from right,
  right-aligned Nastaleeq, readable, no clipping/overflow).
- Non-blocking residuals (by-design tradeoffs, not defects): whitespace
  under the short fees summary beside taller challans and under the
  attendance totals chips; More odd row (AI tutor) leaves an empty cell
  and signed-in card stretches to its pair; tablet tile labels wrap to
  2–3 lines (readable); empty-state pages are short. Stretching cards to
  fill these would look worse. Bottom bar appearing mid-page in 08/09 is
  a full-page-capture artifact of the fixed bar, not overlap in use.
- Docs-only, no code change. Next: coordinator merge to `develop`,
  snapshot-push, live verify; owner real-phone + desktop test still owed.
