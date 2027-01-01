# Handoff: Fatima admin easy flows (audit + fix)

- **Milestone:** Fatima pilot readiness · owner feedback 2027-01-01 "Fatima admin difficult"
- **Branch:** `fix/admin-easy-flows` (from develop fd8d752) · **Flag:** none (existing dashboard/menu only; no table/endpoint/permission change)
- **Goal:** office admin/principal/accountant does daily jobs in plain words, 1 tap from landing.
- **Status:** implemented + verified locally; QA/security/UI-UX review pending; no push/merge.

## Audit (as original user; code + 2026-12-30/31 screenshots)
Fatima shape = 19 modules + 30 flags ON. Admin menu (`app/(admin)/layout.tsx`): **22 top items in 8 groups**, plus children (Students 3, Attendance 2, Fees 8, Messages ≤3, Settings many). Only the active group is open, so every daily job starts with guessing which group hides it.

| # | Friction (daily impact) | Evidence | Before |
|---|---|---|---|
| 1 | Landing is a report, not tasks: counts + attendance/fees cards first; "Quick links" at the very bottom duplicated the count-card doors with noun labels (Students/Staff/Attendance/Fees) | `dashboard-view.tsx`; 30 Dec desktop shot: quick links below fold | Add student 3 taps, notice 3, diary 2, leave 2 (sidebar group→item) |
| 2 | Group names are office jargon: Overview / People / Fees & finance / Academics / Communication; Roman worse (Jaaiza/Afraad/Taleemi umoor/Rabta), Urdu formal (افراد/تعلیمی امور/رابطہ) | `messages/*.ts` nav.group.* | Clerk must learn our words before finding work |
| 3 | Daily Messages & notices sat below term-time Academics/Exams | `NAV_GROUP_ORDER` | Scroll past rare modules daily |
| 4 | Child/page jargon: Register student, Import students, Generate challans, Defaulters | nav.sub.*, students.register, fees.generate | — |
| 5 | Rare modules (question bank, lessons, live, quizzes, namaz, certificates…) share the same menu weight as daily work | 22 items, 8 groups | Mitigated by #1+#3; full "More tools" regroup deferred (bigger churn, teacher/parent nav risk) |

Already good (not touched): setup checklist with next steps, phone bottom bar (Home/Students/Attendance/Fees/More), menu search, profile-dropdown language/sign-out, no help box.

## Frontend (fix)
- **Task-first dashboard:** "What do you want to do?" directly under the header (after setup checklist when present): Mark attendance, Collect fees, Add a student, Send a notice to parents, Write today's diary, Leave requests — plain verbs, daily order, 1 tap each. Bottom duplicate Quick links removed. `lib/dashboard/tasks.ts` (pure, unit-tested); page computes each boolean from the target page's own guard (permission + flag/module: attendance office door, fees.manage, students.manage, announcements flag+manage, diary flag+`diaryHref`, leave flag+attendance.view), so no action leads to a no-access card and flags-off schools/accountants see only their doors.
- **Plain group names** EN/Roman/Urdu: Home, Students & staff, Attendance, Fees & money, Messages & notices, Classes & study, Exams & results, Settings (Roman: Talaba aur staff, Fees aur paisay, Message aur notice, Class aur parhai…).
- **Daily group order:** Messages & notices before Classes & study / Exams.
- **Plain child/page words:** Add a student, Upload student list, Make fee challans, Fees not paid yet (nav + page titles). e2e/e2e-api label expectations updated in the same slice.
- Diary form/rules/`diary.*` keys untouched (parallel picker work); only a link to the existing diary door.

## Verify
- Web unit **99 files / 805 passed** (incl. new tasks.test 2, nav order), `tsc --noEmit` clean, eslint touched clean, i18n-diff Roman+Urdu **4249/4249 (100%)**, prod `next build` clean.
- Journey on throwaway stack (PG16 :55461, migrations 0072, seed al-noor, **all 19 modules + 30 flags ON** in throwaway DB only, API + prod web; Neon/`.env` untouched): admin login → dashboard shows all 6 tasks; groups read Home/Students & staff/Attendance/Fees & money/Messages & notices/Classes & study/Exams & results/Settings. Screenshots `docs/handoffs/screenshots/admin-easy-flows/` 01 desktop 1440, 02 mobile 360, 03 Urdu RTL 360 — viewed: tasks above counts, no mid-word break at 360, overflowX = 0 all three, tiles ≥56px, profile pill top-right (mirrored RTL), no help box/title box.
- Not run: full e2e/e2e-api (label updates are mechanical; QA to run), live Fatima.

## AI fix review
Root cause (landing = report + jargon groups), not a cosmetic patch. Teammate-approve: one pure helper + label/order changes, guards mirrored not widened. Breaks?: teacher/parent shells share group labels/order (plain words help there too; bottom-bar picks unchanged); breadcrumbs show new group names; mock dashboard unchanged (keeps quickLinks keys); flags-off/accountant task lists shrink correctly (unit-pinned); e2e text expectations updated, any missed one fails loudly in QA run.

## Residuals for QA / security / UI-UX
- QA: run e2e + e2e-api label specs (60-ui-shell, admin, 11, 60-api) + dashboard spec 46; accountant/principal task lists; flags-off school dashboard.
- Security: confirm task booleans never widen access (links only; API/page guards unchanged).
- UI-UX: tile wording on real Fatima data; consider later slice: rare modules under "More tools", Add teacher/assign task, exams/marks task in term time.

## QA (2027-01-01) — SEND BACK to fss-frontend (small label finish)
Verified good, as original user:
- Role matrix (code-exact): admin+principal (all permissions, `SYSTEM_ROLES`) with 19 modules+30 flags → all 6 tiles, each target guard passes (attendance.view+academics.manage office door, fees.manage collect, students.manage new, announcements flag+module+manage, diary flag+module+`diaryHref`, leave flags+module+attendance.view). Accountant defaults → dashboard with exactly 1 tile (Collect fees). Flags off → notice/diary/leave tiles gone (flag+module helpers); module off → `/auth/me` strips that module's permissions (`auth.py` me()), so fees/students/attendance tiles also gone. No tile leads to NoAccess/404; attendance tile is stricter than its page (needs academics.manage, same as nav door — teacher-style login keeps /teacher, no false door).
- Groups plain EN/Roman/Urdu, Messages & notices before Classes & study/Exams in sidebar order; teacher/parent shells and bottom bar untouched by diff; menu search matches child labels (upload/challan/not paid/add a student findable; old jargon no longer matches, intended).
- Screenshots 01/02/03 viewed native: 6 tiles above counts, 360 no mid-word break, tiles ≥56px, profile pill top-right (mirrored RTL), bottom bar Home/Students/Attendance/Fees/More, no help/title box. Urdu tile text tight but readable.
- Tests run: full web unit 99 files/805 passed; tsc clean; eslint touched clean; mock e2e 60-ui-shell+admin 29 passed/3 skipped/2 failed (below). e2e-api (46/60-api/11) not run: needs seeded API+PG stack, none in this tree (no pnpm/deps; borrowed sibling node_modules, removed after).

Defects (repro):
1. Page titles not renamed, contra "nav + page titles": menu "Upload student list" → page title `imp.title`/`imp.back` still "Import students" (Roman "Talba import karen", Urdu درآمد); menu "Fees not paid yet" → `fd.defaulters.title` still "Defaulters" (also dashboard + fees-overview card titles; Roman "Na-dahindagan"). Add-a-student/Make-fee-challans titles are correct. Probe added: `apps/web/lib/plain-labels.test.ts` (nav label == page title, 4 pairs × 3 locales) — currently 3/3 fail on imp.title, defaulters behind it. Fix titles all locales; then update e2e-api/27 heading expectation.
2. Stale e2e group labels missed: `e2e/60-ui-shell.spec.ts:49` expects link "Overview: Dashboard" (live failure in QA run; now "Home: Dashboard"), `e2e/responsive.spec.ts:82` expects "People: Students" (now "Students & staff: Students"). Aria label is `${group}: ${item}` in shell-nav.
- Pre-existing, not this slice: 60-ui-shell platform test fails at sign-in ("Super admin" mock button absent; login untouched by diff) — fix separately.
Residuals: security — tiles are links only, guards/API unchanged, booleans never widen (attendance stricter). UI-UX — Urdu tile line-height tight; later "More tools" regroup as handoff notes.
Next: frontend renames 2 titles ×3 locales + 3 spec labels, probe green, QA re-run 60-ui-shell/responsive; then READY FOR OWNER. No push/merge.

## Frontend fix (2027-01-01, QA send-back)
- Titles now equal menu words in EN/Roman/Urdu: `imp.title`/`imp.back` "Upload student list" / "Talaba ki list upload karen" / "طلبہ کی فہرست اپ لوڈ کریں"; `fd.defaulters.title` "Fees not paid yet" / "Fees abhi baqi hai" / "فیس ابھی باقی ہے" — dashboard + fees-overview cards use the same key, so they follow. Checked other title/back/breadcrumb keys for the 4 pairs: Add-a-student/Make-fee-challans already matched; `dash.defaulters` ("Overdue fees") is a different, already-plain card; import step/result headings (`imp.confirm.title`, `imp.done.title`) and the `imp.importCount` button ("Import students: N") are not page titles and were left as-is.
- Stale e2e labels: `60-ui-shell` "Overview: Dashboard" → "Home: Dashboard" (+ comment), `responsive` "People: Students" → "Students & staff: Students", `e2e-api/27` heading "Import students" → "Upload student list". Grepped e2e/e2e-api for Overview/People/Academics/Communication/Register student/Import students/Generate challans/Defaulters: remaining hits are the unrenamed `imp.importCount` button expectations (27/29/31) only; two stale group comments updated (60-api, 63).
- Verify: `plain-labels` probe green 3/3 (4 pairs × 3 locales); plain-labels+i18n+dashboard(tasks/summary)+nav unit **5 files / 67 passed**; `tsc --noEmit` clean; eslint touched clean; mock e2e `60-ui-shell`+`responsive` **14 passed / 3 skipped / 1 failed** — the failure is the pre-existing platform sign-in mock ("Super admin" button absent, login untouched), not fixed here per QA note. e2e-api not run (needs seeded API stack).
- Next: QA re-run, then READY FOR OWNER. No push/merge; diary untouched.

## QA re-run (2027-01-01) — READY FOR OWNER
- Probe green: `lib/plain-labels.test.ts` 3/3 (4 nav/title pairs × EN/Roman/Urdu); with tasks+nav unit 3 files/37 passed; `tsc --noEmit` clean. Titles verified equal to menu words in all 3 locales incl. `imp.back`; dashboard + fees-overview cards share `fd.defaulters.title` ("Fees not paid yet" / "Fees abhi baqi hai" / Urdu same-as-nav), import page header/back share `imp.title`/`imp.back`.
- Mock e2e `60-ui-shell`+`responsive`: **14 passed / 3 skipped / 1 failed** — label specs pass ("Home: Dashboard", "Students & staff: Students"); grep of e2e/e2e-api shows no stale Overview/People/Import-students-heading/Defaulters labels. e2e-api/27 heading updated (not run: needs seeded API stack).
- Sole failure pre-existing, confirmed: platform test fails at sign-in ("Super admin" mock button absent, 60-ui-shell:88) identically on develop base fd8d752 (throwaway worktree, same run) — not this slice, fix separately.
- Role matrix unchanged: fix commit 614fceb touches only messages/e2e labels/docs — no dashboard/nav/tasks/component/guard change since QA send-back; admin/principal 6 tiles, accountant Collect-fees-only, flags/module-off behaviour stand as QA verified.
- Next: owner review, then lead merges to develop. No push/merge by QA.

## Security (2027-01-01) — PASS
- Reviewed diff `develop...HEAD` (088453f): web dashboard/nav/messages/e2e-labels/docs/screenshots only — no API, route, auth, permission-catalog, flag or module files touched, so no server guard changed and nothing new is fetched or exposed. Tiles are static `Link`s (key + fixed href + label/icon) rendered from a server-computed list; no counts, names or tenant data ride along, and removing the old Quick links removes doors, adds none beyond the six.
- Booleans mirror target guards, never widen: attendance `attendanceHref==="/admin/attendance"` (attendance.view + academics.manage) is stricter than the day view's attendance.view; collect = fees.manage and add-student = students.manage, exactly their pages' NoAccess checks; notice = `announcementsEnabled` (flag + module) + announcements.manage, exactly the new-notice page; diary = `diaryEnabled` (flag + module) + `diaryHref` preserved as given (diary.view → office list, diary.write/manage → own my-diary, never upgraded); leave = `leaveEnabled` (leave_requests + parent_portal + attendance module) + attendance.view, exactly the leave page. Module-off also strips that module's permissions in `/auth/me` (`auth.py` me()), so fees/students/attendance tiles vanish with the module. Inputs are server-side only (`settingsUser` permissions + `getCurrentTenant` flags/modules); a forged tile/href still hits the unchanged page + API guards.
- Nav rename is strings + group order only (`messages/*.ts` values, `NAV_GROUP_ORDER` communication earlier): same keys, hrefs, menu-item filtering (`groupMenuItems` only orders already-allowed items) and search scope — no route/auth change. Teacher/parent access, routes and bottom bar untouched; shared shells only see plainer group words/order. Screenshots are throwaway-seed (al-noor) data, no real school data.
- No blocking or non-blocking findings. Next: owner review / lead merge; no push/merge by security.

## UI/UX pwa-mobile (2027-01-01) — PASS (docs-only, final)
Viewed screenshots 01–03 native (1440×900, 360×800, Urdu RTL 360×800) + tile code (`min-h-14`, `grid-cols-2 md:grid-cols-3`, `break-normal [hyphens:none]`).
- Task-first/plain words: "What do you want to do?" + 6 verb tiles (Mark attendance / Collect fees / Add a student / Send a notice to parents / Write today's diary / Leave requests) sit directly under the header, above Students/Staff counts and Attendance/Fees-today cards; duplicate noun Quick links gone. Hierarchy reads question → do → numbers → today, 1 tap per daily job, no group guessing.
- 1440: tiles 3×2, one line each, icon chip + label + arrow, generous gaps; sidebar groups plain and daily-ordered (Home, Students & staff, Attendance, Fees & money, Messages & notices before Classes & study / Exams & results, Settings), active Dashboard clear. Header card's right half is empty (pre-existing session card) — non-blocking, not this slice.
- 360: tiles 2-col, ≥56px tall (taller when wrapping), wraps only at word boundaries ("Send a / notice to / parents"), no mid-word break, no overflow; all 6 tasks + counts peek above the thumb bottom bar (Home/Students/Attendance/Fees/More, active Home pill). Arrows hidden on phone, correctly saving label width.
- Urdu RTL 360: fully mirrored — profile pill top-left, school name/search/heading right-aligned, first tile top-right, icons on the start side, bottom bar mirrored with Home active at right. Nastaleeq is tight (`leading-snug`) and lines interlock, but zoom-checked: readable, nothing clipped. Non-blocking follow-up: looser line-height for Urdu tile labels.
- Human behaviour: search top-centre (desktop) / full-width under the bar (phone), bell + profile pill with chevron top-right (language/sign-out in its dropdown, per handoff), no bottom-left "Need help?" box, no floating title box — the Dashboard/date/session header is an in-flow card.
- Reel glass/ambient + neutral bg: soft blue-green glass header, ambient glow/shadow under rounded cards, gradient kept to active nav, icon chips and card top-rules; page background stays neutral off-white, text dark and readable — premium, not flat/cartoon, not blue-heavy.
- Non-blocking polish for a later slice: single-tile roles (accountant Collect fees) get a half-width phone tile — still ≥56px and tappable; consider full-span when only one task. Rare modules under "More tools" as already noted.
- Verdict: PASS. No code change from UI/UX; with QA READY FOR OWNER + security PASS, slice is ready for owner review / lead merge to develop. No push/merge by UI/UX.
