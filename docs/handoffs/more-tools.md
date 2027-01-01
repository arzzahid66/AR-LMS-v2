# Handoff: More tools — rare admin modules grouped (easy UX)

Branch `fix/more-tools` from develop `cfe7929`. Owner: Fatima admin found menu
difficult; daily work first, rare modules together, plain words, easy to use.

## Backend (agent 1)
PASS, no backend/API/permission/flag change. Grouping is presentation-only;
gating stays in `navFor`/API layouts. Risks noted: branch on `/admin` prefix
(teacher/parent unchanged), accountant shop, search/breadcrumb follow group,
empty group hidden. Pre-existing gap: API admin menu had no tutor/website/shop.

## Frontend (agent 2)
- New nav group `more` ("More tools" / "Aur tools" / "مزید ٹولز"), ordered after
  Exams & results, before Settings. Admin-only rare segments: syllabus,
  certificates, questionbank, lessons, live-classes, quizzes, tutor, website,
  shop, namaz. Daily groups keep students/staff, attendance, fees/payroll,
  messages/notices, diary/timetable/classes, exams.
- Teacher/parent grouping untouched (same segments are their daily work).
- Accountant shop counter stays in Fees & money (mock `navFor` + API layout
  role check); office admin sees it in More tools.
- Fixed missing API-mode menu entries: AI tutor, School website, School shop
  now appear when flag+module on and user holds view/manage — exactly the
  page guard. Before: reachable only by typed URL.
- Dashboard polish from admin-easy follow-ups: single task tile spans full
  width; tile label line-height loosened for Urdu Nastaleeq.
- Tests: web unit 100 files / 810 passed (nav 33 incl. new More-tools test,
  i18n parity), tsc + eslint touched clean. No migration/flag/permission.

## Security (agent 4)
PASS: no access widening; new entries mirror page guards exactly (same
enabled helpers + view/manage); accountant check only relabels group;
teacher/parent unchanged; no data exposure.

## UI/UX (agent 5)
PASS: daily groups first, one collapsed More tools, plain labels x3,
search/breadcrumb/auto-open follow, empty group hidden, dashboard tile
polish, owner bar held (profile dropdown, no help box, no title box),
desktop+360 overflow 0. Populated group shot via QA local mock below.

## QA (agent 5) — READY FOR OWNER
Independently verified on 9d8cf48 (+ QA probe tests below):
- All 10 rare `/admin/*` segments → `more`, ordered after Exams, before
  Settings; daily admin groups unchanged. Teacher/parent full tables
  unchanged (lessons/live/syllabus/questionbank/tutor academics, quizzes +
  parent certificates exams, namaz attendance) — never `more`.
- Accountant shop → Fees & money in mock `navFor` and via explicit API-layout
  `group:"fees"` override (probe: breadcrumb/active/search all follow fees);
  office admin (incl. accountant+admin/principal) → More tools.
- Search by item and by group name, active-group auto-expand, and deeper-page
  breadcrumb (More tools → Lessons; none on section page) verified by probe.
  Empty More tools group hidden when no rare item is allowed.
- New tutor/website/shop menu gates = page guards exactly: same
  `*Enabled()` (flag+module) as each `page.tsx`, plus view-or-manage matching
  each office component's `NoAccess` condition. No widening, no duplicate
  entries; all other rare href helpers return `/admin/*`.
- Dashboard single tile: `cn`/twMerge resolves to `grid-cols-1
  md:grid-cols-1` (checked); multi-tile grid untouched.
- Tests: nav 35/35 (2 QA probes added), full web 100 files / 812 passed,
  tsc clean, eslint touched files clean, `next build` OK.
- Screenshots `screenshots/more-tools/`: desktop + phone-360 stock mock
  (rare flags off → no empty More tools, 0px overflow) and
  desktop/phone-360 `-more-tools` with rare modules/flags temporarily
  enabled in the local mock only (reverted, not committed): all 10 items
  under MORE TOOLS after Exams & results, 0px overflow at 360.
- Not verified live: API-mode Fatima menu (no Neon/prod touched); gate
  equality is by code comparison above. Owner real-phone test still owed.

## Residuals
- Fatima real-phone login/install/alerts test (owner).
- Push worker needs VPS (unchanged).
