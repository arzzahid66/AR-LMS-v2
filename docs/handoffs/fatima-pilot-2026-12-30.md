# Fatima School and College pilot switches (2026-12-30)

- Tenant `test-school` (Fatima School and College) only: all 19 modules enabled
  (students, attendance, fees, announcements, diary, timetable, exams, payroll,
  idcards, certificates, syllabus, chat, namaz, questionbank, shop, lms,
  onlineexams, aitutor, website).
- 30 feature flags set to pilot stage and listed for test-school only, incl.
  `lms_live_classes`, `school_shop`, `school_website`, `lms_basics`,
  `online_exams`, `question_bank`, `ai_quiz_generator`, `ai_tutor`,
  `staff_late_rules`, `parent_portal`, `teacher_parent_chat`.
- Verified in Neon with tenant context set (RLS hides rows without it):
  modules_on=19, pilot_flags=30; demo data present (9 students, 5 staff,
  4 classes, 2 sections). Neon alembic 0061.
- Live: API health/db ok, web login 307, Super Admin 200. Recurring live
  classes code is deployed (develop c5482a9). Staff late-rules code is merged
  locally (40b5201) but its GitHub snapshot-push approval expired, so
  `/attendance/staff/late-settings` is still 404 live until Abdul approves
  the push; the flag/settings table are ready in Neon.
