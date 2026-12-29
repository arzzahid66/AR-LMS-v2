# Handoff: Phase 3 LMS live-class recipients

- **Milestone:** Phase 3, owner request 29 Dec 2026 (teacher/admin creates a
  Google Meet live class and sends it to the whole class or selected students)
- **Branch:** `feature/lms-live-recipients` in clone `~/workspace/AR-LMS-v2-recipients`
  (base: livejoin develop — neutral bg + background photo + join attendance 0058,
  whose snapshot push was still pending; this push carries both)
- **Feature flag:** unchanged — module `lms` + flag `lms_live_classes`, still OFF.
  No new flag/permission (lms.view/write/manage + parent_portal as before).
- **Goal:** creator picks whole class/section (default) or selected students;
  a selected class reaches only those students' parents on the parent app.
- **Status:** backend ☑ · frontend ☑ · security ☑ (tests) · qa: see PROGRESS

## Spec

- Migration `0059` (revises `0058`): `live_class_sessions.audience`
  ('section' default | 'selected', UPDATE grant extended) +
  `live_class_recipients` (tenant_id, composite PK/FKs session+student,
  RLS enable+force, audit, unique per student+session, `removed_at` stamp
  instead of delete, no DELETE grant). Leak test + conftest cleanup include it.
- API: create/edit accept `audience` + `student_ids` (edit: omitted = unchanged).
  Selected needs ≥1 student, cap 500, every student currently enrolled+active
  in that section else 422; section audience with student_ids is 422.
  `GET /lms/live-classes/roster?section_id=` = picker students, office in
  branch scope or teacher assigned to the section, else 404.
  Out carries `audience`, `recipient_count`, `recipient_ids` (ids only for
  host/office; families/view-only get []). Roster/attendance counts are
  audience-aware (selected = recipients only).
- Parent/student: section list filters selected classes to recipients only;
  join by a non-recipient is 404 with no link (invisible, like another
  section). Join window (15 min before → end) and join attendance unchanged.
- Web: create/edit form audience radio (Whole class/section | Selected
  students only) + searchable checkbox picker (select all/clear, count,
  44px rows, 360px-safe); office/teacher row shows a Whole section /
  Selected students · N chip. i18n 14 keys EN/Roman/Urdu.

## Verify

- API `tests/test_lms_live.py` 7 passed incl. new
  `test_selected_students_recipients` (roster scope, validation, selected
  parent sees+joins, other section-A parent invisible+404, whole-section
  both parents, edit switch section↔selected). Migration downgrade/upgrade.
- Screenshots: `~/workspace/AR-LMS-v2-screenshots/phase3-lms-live-recipients/`
