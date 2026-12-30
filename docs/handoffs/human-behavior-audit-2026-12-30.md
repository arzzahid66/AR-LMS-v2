# Human-behavior UI audit — 2026-12-30

Owner direction: normal human placement, think the design yourself, no boxes
around titles, account things in the top-right profile dropdown. Audited all
areas (admin / teacher / parent / Super Admin / login) for duplicate actions,
primary-button position, back/cancel/save order, destructive prominence,
search/filter placement, empty states, breadcrumb/title duplication, mobile
bottom-nav vs drawer duplication, table action menus.

## Audit verdicts (already human, left alone)

- List pages: title left, primary action top-right, search/filters below the
  header, count line, empty state with search-aware copy (students/staff/
  fees/exams/diary/messages/timetable spot-checked).
- Tables: whole-row links + visible inline actions; no hidden overflow menus
  anywhere. Print tables untouched.
- Login: language switcher pre-sign-in (needed), forgot-password under the
  form, school-code escape at the bottom. No duplicate sign-in.
- Dashboard quick links duplicate sidebar/bottom-nav destinations on purpose
  (shortcut cards are the dashboard's job).
- Bell top-right duplicates the Messages/Announcements menu item on purpose
  (standard notification placement).
- Form order app-wide is primary first (top on stacked phones), cancel after;
  kept as the house convention, one outlier aligned (below).

## Fixes (root cause, shared components first)

1. **Account links moved to the profile dropdown** (`ProfileMenu.accountLinks`,
   plumbed through `AppShell`/`ShellChrome`): My profile + Change password
   (admin/teacher API layouts), Change password (parent). Removed from the
   sidebar Settings group (school settings ≠ account) and from the parent
   More card. Mock/super-admin shells pass none (those pages are API-only).
2. **Breadcrumb no longer repeats the title** (`breadcrumbsFor`): section
   pages get no crumb (sidebar highlight + H1 already say it); deeper pages
   keep crumbs and the section crumb now links back to the list. Crumbs
   hidden on phones, where the back link + bottom bar carry navigation.
3. **Sidebar self-children removed**: "All students / All staff / Fees
   overview / Student attendance / All schools" duplicated their parent item's
   own link. Real sub-pages (Register, Import, Collect fee, Add a school…)
   stay.
4. **One drawer door on phones**: top hamburger removed when the bottom bar's
   More opens the same drawer (kept only if there is no bottom bar).
5. **Parent phone bar capped at five tabs** (Home / Attendance / Fees /
   Messages / More) instead of a sideways-scrolling bar of up to ~15 with
   More itself off-screen. Menu building extracted to `lib/parent/menu.ts`
   (one builder for shell + More page); the More page now lists the sections
   the bar leaves out (child param preserved). Desktop sidebar unchanged.
   Trade-off: Namaz moves from the bar into More when everything is on.
6. **Destructive actions wear danger, not brand**: new `destructive` Button
   variant + `ActionButton danger` prop (armed confirm). Applied to
   delete/cancel/remove/discard/reject confirms and reverse/void/revoke/
   unlink/delete submit buttons. Publish/accept/start confirms stay brand.
7. **Cancel/save order**: challan reverse form aligned to the house order
   (primary first) and its confirm is destructive.

## AI-fix review (owner rule)

- Root cause or one case? Shared shell/menu/button components; no per-screen
  special cases.
- Would I approve a teammate's diff? Yes: menu builder extraction removes
  layout/More drift; breadcrumb rule is one condition with tests.
- What else could break? Menu search no longer finds My profile/Change
  password (they are in the dropdown); parent Namaz leaves the phone bar;
  drawer close focus falls back when no hamburger exists (guarded); parent
  PWA-off pill row and desktop sidebar unchanged.

## Verification

- Web unit 87 files / 659 passed (3 new parent bottom-menu tests, breadcrumb
  expectations updated), tsc clean, eslint clean on touched shell files,
  `next build` clean.
- Playwright mock e2e: shell + 60-ui-shell + teacher-parent 51 passed
  (1 stale "All schools" expectation fixed, rerun green), responsive 10 passed.
- Screenshots desktop 1440 + mobile 360 (login, admin students/profile
  menu/drawer, teacher, parent, platform), 0px overflow, visually inspected:
  `~/workspace/AR-LMS-v2-screenshots/human-behavior-audit/`. Parent five-tab
  bar is API-mode only, so mock shots show the pill row; bar logic is
  unit-tested, owner to eyeball on the test school.
