# Handoff: Teacher menu AI tutor row (API mode)

Branch `fix/teacher-tutor-menu` from develop `6089444`. Residual (3) of
`teacher-more-easy.md` QA: the API-mode teacher menu had no AI tutor row
although `/teacher/tutor` exists and the mock menu carries it — a teacher
could only reach the tutor by typed URL.

## Frontend (backend: no change)
- `apps/web/app/(teacher)/layout.tsx`: one row added to the API teacher
  menu, built after Quizzes and before Messages, gated exactly
  `aiTutorEnabled(school) && (canViewTutor(me.permissions) || canManageTutor(me.permissions))`
  — the same gate as the admin menu row, and parity with the page itself
  (`/teacher/tutor` 404s without the flag/module, `StaffTutorPage` refuses
  without view/manage). Label `t("nav.tutor")` (existing EN/Roman/Urdu
  strings, none changed). Grouping already maps `/teacher/tutor` to
  Study & results, last in that heading; bottom bar unchanged (daily picks
  outrank it, dock short label "Tutor" already existed).
- No API/auth/permission change: the row only links to a page the same
  gate already guarded; nobody gains access they did not have.

## Tests
- `lib/nav.test.ts`: pinned full API teacher menu now includes the tutor
  row (Study & results order exams/quizzes/syllabus/question bank/tutor,
  every href exactly once); dock-fit audit adds `/teacher/tutor` (sparse
  fallback fill); new focused source test pins the layout gate string,
  its parity with the admin layout, href/label, build order
  quizzes < tutor < chat, and study grouping.
- `lib/nav.teacher-qa.test.ts`: exhaustive API-menu fixture now 17 rows
  (all 131,072 subsets + bottom-bar subsets still exhaustive, unweakened);
  mock-teacher golden renamed (tutor now in both menus).
- Web unit full: **110 files / 882 passed** (was 881, +1 focused).
  `tsc --noEmit` + eslint (touched) clean; production `next build` clean
  (rebuilt after harness removal).

## Screenshots
Throwaway harness route rendering the real `AppShell` with the API-mode
teacher menu shape over the mock tenant (route deleted before commit;
seed school only, no live data), Study & results expanded:
`screenshots/teacher-tutor-menu/` 01 desktop 1440, 02 mobile 360 More
drawer, 03 Urdu RTL 360 drawer — AI tutor / اے آئی ٹیوٹر visible under
Study & results / پڑھائی اور نتیجہ, overflowX = 0, viewed native.

## Residuals / next
- 5-agent complete: backend PASS, frontend done, QA READY FOR OWNER,
  security PASS, UI/UX PASS. Merged develop cb45b8f; snapshot-pushed
  GitHub AR-LMS-v2 develop 044e786 (5 text files, PNGs local); live API
  health/db 200, Fatima FSS01 login 200, Super Admin 200. No Neon;
  source AR-LMS/main untouched.
- Owner check after live: a Fatima teacher with tutor permission sees
  AI tutor under Study & results; without the flag/permission, no row.
