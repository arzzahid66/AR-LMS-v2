"""exams module: date sheets, marks entry, published result cards (Phase 2).

Gated by module `exams` and feature flag `exams_results` (both must be on);
permissions exams.view / exams.manage / exams.marks for staff, guardian links
for parents (published exams only). It reads the core academic tables
(branches, classes, sections, subjects, class_subjects, staff, students,
enrollments, guardians, academic_sessions, teaching_assignments) with SQL and
imports nothing from other modules.
"""

from app.core.modules import Module
from app.modules.exams import office, parent

router = office.router

module = Module(key="exams", router=router)
# The parent's own view of this module's data: mounted by app.main at /api/v1/parent.
parent_router = parent.router
