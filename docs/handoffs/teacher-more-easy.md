# Handoff: Teacher navigation easy grouping (easy UX)

Branch `fix/teacher-more-easy` from develop `d0a2e86`. Owner: Fatima School
& College flows easy to use/understand, plain words, daily tasks first.

## Audit
- There is **no teacher More page**. The closest teacher navigation is the
  grouped sidebar (desktop/tablet rail) + phone bottom bar whose fifth
  "More" tab opens the same grouped drawer — that is what this slice fixes,
  mirroring the parent More headings (`parent-more-easy.md`).
- Before: teacher rows sat under office headings in office order — Students
  & staff, Attendance (gate scan + namaz), Fees & money (my payslips,
  monthly) all before Messages & notices and a 7-row Classes & study bucket
  mixing daily diary/timetable/lessons with term-time syllabus/question
  bank. Only Home + the active group were open, so daily work needed a tap
  to unfold. Phone bottom bar picked Students over Timetable.

## Frontend (backend: no change)
- `lib/nav.ts`: teacher-area (`/teacher/*`) items group under plain
  headings — **Every day** (Home, attendance, my classes, diary, timetable,
  announcements, messages, lessons, live classes, gate scan), **Study &
  results** (exams, quizzes, syllabus, question bank, AI tutor), **Other
  things** (students, namaz, my payslips, my leave, any future/unknown
  section in menu order — never dropped). Daily-first row order is explicit
  (`TEACHER_HREF_ORDER`), independent of layout build order. Presentation
  only over the items the teacher layout / `navFor` already gated by module,
  flag and permission: hrefs, children (My leave under Home), badges and
  access untouched. Office/admin, accountant, platform and parent grouping
  unchanged (`/admin/students` still People there; the teacher menu's
  Students link is tagged `other` in the teacher layout only).
- `components/shell-nav.tsx`: first heading opens by default (office/
  platform first heading is Home, as before; teacher Every day now needs no
  tap), sun/book/dots heading icons, segment icons for my-classes /
  live-classes / payslips. Phone bottom bar for a teacher picks Home, My
  classes, Diary, Timetable (Students stays in the drawer); office picks
  unchanged. Search/breadcrumbs/active-group follow the plain headings.
- i18n: 3 new keys × EN/Roman Urdu/Urdu (`nav.group.daily/study/other` =
  Every day / Roz ke kaam / روز کے کام, Study & results / Parhai aur result
  / پڑھائی اور نتیجہ, Other things / Aur cheezen / دوسری چیزیں — same
  wording as parent More). Parity test green. Mock e2e teacher expectation
  updated to the Every day heading.

## Verified
- Web unit full: **109 files / 861 passed** (was 109/857; 4 new in
  `lib/nav.test.ts`: full teacher menu headings/order/exactly-once +
  children/badge preserved, few-flag empty headings omitted + unknown
  section kept in Other + office/parent grouping unchanged, search/
  breadcrumb/active, bottom-bar daily picks). tsc + eslint (touched) clean.
  `next build` clean.
- Throwaway stack (own PG16 :55521, migrations to 0075, seed al-noor, all
  teacher modules + flags on in throwaway DB only, Neon/`.env` untouched,
  torn down after; API :8095, prod web :3295): teacher journey **16/16** —
  desktop 1440 headings in order, Every day open by default, daily rows
  visible, payslips not daily, every href exactly once, diary row opens
  `/teacher/diary`; tablet 768 rail aria-labels start Every day; mobile 360
  bottom bar Home/My classes/Diary/Timetable + More drawer headings; Urdu
  RTL 360 headings روز کے کام first; overflowX = 0 everywhere.
- Mock e2e 60-ui-shell + teacher-parent + responsive: 32 pass / 3 skip /
  2 fail, then teacher spec fixed and re-run pass; sole remaining fail is
  the platform "Super admin" sign-in mock, pre-existing on develop
  (documented in `admin-easy-flows.md`).
- Screenshots viewed native: `screenshots/teacher-more-easy/` 01 desktop
  1440 (all headings expanded), 02 tablet 768 rail, 03 mobile 360 More
  drawer, 04 Urdu RTL 360 drawer. Profile pill top-right (mirrored RTL),
  no help box, no box around school title, neutral background, tenant
  accents only. Seed data only (Al-Noor demo school, not Fatima School &
  College).

## Residuals / next
- QA / security / UI-UX review, then coordinator merge to `develop`,
  snapshot-push, live verify. Owner real-phone + desktop test still owed.
- Staff who land in the admin area (`/admin/my-*`) keep office grouping;
  only the teacher area got plain headings. Revisit if Fatima teachers use
  the admin area daily.
- No push/merge/Neon by this slice; source AR-LMS/main untouched.

## QA (independent, 2027-01-02) — READY FOR OWNER
- Probe `apps/web/lib/nav.teacher-qa.test.ts` (10 tests, committed
  separately): **all 65,536 subsets** of the full 16-row API teacher menu —
  every href exactly once, right heading, heading order, no empty heading,
  same item objects (children/badge intact), input unmutated; **all
  262,144 mock flag combinations** — teacher hrefs once, daily/study/other
  only; unknown/query/disabled rows kept in menu order, never in bottom
  bar/search; golden all-modules+flags grouping for admin / accountant /
  parent / platform (no teacher headings, order unchanged); bottom bar
  API Home/My classes/Diary/Timetable, mock Home/Attendance/Diary/
  Timetable, office/platform picks unchanged, subset picks always allowed/
  unique/≤4/Home-first; heading strings equal parent More in EN/Roman/Urdu.
- Full web unit **110 files / 871 passed** (861 + 10 probe); tsc + eslint
  (touched + probe) clean. Mock e2e 60-ui-shell: admin desktop+phone,
  teacher desktop, parent pass, plus new QA teacher-phone test (360 bottom
  bar `/teacher`+`/teacher/attendance`, More drawer Every day open, no
  empty Study/Other, no overflow, Attendance navigates). Sole fail is the
  pre-existing platform "Super admin" mock sign-in (school login has no
  such button; untouched by this commit).
- Screenshots viewed native: 01 desktop 1440 headings/order/icons, profile
  pill top-right, no help box; 02 tablet 768 rail in daily→study→other
  order; 03 mobile 360 drawer Every day open, Study/Other closed; 04 Urdu
  RTL 360 mirrored, روز کے کام first. No overflow/clipping seen.
- Flags/permissions: diff adds only the `other` tag inside the existing
  `students.view` guard; grouping is presentation over already-gated rows.
- Residuals (non-blocking): (1) shell now auto-opens the first heading for
  every area — office staff **without** Dashboard get their first group
  (e.g. Students & staff) expanded where it was closed; grouping/hrefs
  unchanged and it fits easy-UX, but "office unchanged" holds only with
  Dashboard. (2) Bottom-bar teacher detection keys on the `/teacher` Home
  row (always present in API + mock menus); a hypothetical Home-less
  teacher menu would fall back to office picks incl. Students. (3) API
  teacher menu still has no AI tutor row (mock does) — pre-existing.
- No merge/push/Neon by QA; owner real-phone + desktop test still owed.
