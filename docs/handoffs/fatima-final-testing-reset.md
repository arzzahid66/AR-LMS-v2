# Handoff: Fatima final-testing demo reset + guide

- **Milestone:** Pilot final testing
- **Branch:** develop (data reset + small teacher Attendance easy-UX fix)
- **Feature flag:** existing Fatima modules/flags preserved
- **Goal (one line):** A non-technical tester can test Admin, Accountant, Teacher and Parent flows on realistic Fatima data by following one PDF guide.
- **Scope / out of scope:** Reset Fatima operational/demo data only; preserve tenant identity, FSS01, branding/logo/background, modules/flags, system roles, Main Campus and admin login. No source-repo or `main` change.
- **Status:** data reset done · guide done · owner/brother testing pending

## Data reset (2027-01-02)
- Owner explicitly approved deleting old Fatima demo data for final testing.
- One guarded Neon transaction: tenant/admin identity asserted before delete; FK-ordered tenant-scoped deletes; audit history cleared after operational deletes; seed inserts in same transaction.
- Preserved: Fatima School & College, slug `test-school`, code `FSS01`, domains, branding/logo/background, 19 modules, 30 pilot flags, system roles/permissions, Main Campus, admin user.
- New data: session 2026-27; Class 1/2/3 Section A; 10 students each (30); 3 class teachers + accountant; 6 subjects; Mon-Fri timetable (90 teaching periods + breaks, zero teacher/section clashes); attendance, diary, announcement and published December monthly test (6 papers, 60 marks).
- Fees: Class 1 Rs 1,000, Class 2 Rs 1,500, Class 3 Rs 2,000 monthly. January 2027: 30 challans, Rs 45,000 billed, Rs 31,500 collected, Rs 13,500 remaining.
- Salaries: teachers Rs 18,000 / 20,000 / 22,000; accountant Rs 30,000. December 2026 payslips paid; January payroll left for accountant testing.
- Role logins created for accountant, three teachers and one parent with two children (Class 1 + Class 3). Passwords are only in the owner guide PDF, not in this repo note.

## Guide
- PDF: `~/workspace/your_files/fatima-final-testing-guide/Fatima-School-Final-Testing-Guide.pdf` (15 pages, A4, Roman Urdu, checkboxes, bug-report form).
- Editable source copy beside it: `Fatima-School-Final-Testing-Guide-source.txt`.
- Guide order: login/data/logins, portal basics, Admin, Accountant, Teacher, Parent, confusion points, final checklist, bug form.
- Easy-UX points called out explicitly: teacher Attendance menu/dock then class choice (Home class card also works), language/sign-out in top-right profile, mobile bottom bar + More, short dock labels, accountant/parent scope limits, diary/marks locking rules.

## Easy-UX fix
- Audit found Attendance missing from teacher menu, phone dock and menu search; tester would ask where attendance is.
- Fix: Attendance item in teacher menu; `/teacher/attendance` without a section is now a plain class-picker ("Choose your class to mark today's attendance") instead of redirecting Home; phone dock is Home / Attendance / Diary / Timetable. Guide updated to match.
- Tests: nav teacher QA + nav + i18n 74 passed; TypeScript clean.

## Verification
- DB read-back: 3 classes x 10 students, correct class teachers, 6 active users with expected roles, 30 challans, 24 payments, 4 salary structures/payslips/payments, timetable 18 periods/day Mon-Fri, zero clashes, parent linked to Ali Hassan + Maryam Hassan.
- New role password hashes verified against guide passwords (argon2); admin login preserved.
- Live checks: API `/health/db` ok; Fatima FSS01 login page HTTP 200 after redirect.
- PDF rendered and visually checked page-by-page via contact sheet; login page checked at full size.
- Not done: authenticated live browser journey for each role (generic subagent has no live browser); owner/brother final testing is the next step.
