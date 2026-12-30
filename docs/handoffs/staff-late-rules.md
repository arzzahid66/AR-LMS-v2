# Staff late rules (`feature/staff-late-rules`)

Owner approval 2026-12-30: "Recurring + late rules repo YES".

## What
- Settings per school (migration 0061 `staff_late_settings`, RLS forced + audit + leak test): school start time (default 08:00, fallback when a person has no shift start), grace minutes (default 10, 0–120), late days per deduction day (default 3, 1–31). Flag `staff_late_rules` OFF for every school.
- Flag on: saving a Present/Late record with a check-in auto-marks Late when check-in is past start + grace (late minutes = minutes beyond grace), else Present. No check-in / Absent / Leave / Half day unchanged. Flag off: exactly the old manual behaviour.
- Monthly report (+ member month + CSV): late days and deduction days as information only — salary/payroll is never changed. Settings form on the staff monthly report (staff.manage to save).
- i18n 11 keys EN/Roman/Urdu (4163/4163 = 100%).

## Verified (isolated `fss_recurring`)
- API `test_staff_attendance.py` 16 passed (new: flag-off defaults/403/manual, bounds, auto-late beyond grace, school-start fallback, inside-grace Present, resave no-op, monthly deduction info, CSV column, flag-off again zero info); tenant isolation included in the 34-pass run before the CSV index fix.
- Migration downgrade 0060 / upgrade 0061 clean; ruff/mypy/tsc/eslint clean.
- Local live check: 08:30 check-in with 08:00 start + 10 grace saved as Late, 20 minutes. Screenshots desktop 1440 + mobile 360 in `~/workspace/AR-LMS-v2-screenshots/staff-late-rules/`, visually checked, no side scroll.
