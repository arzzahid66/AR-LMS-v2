"""timetable module: weekly periods per section, clash-free (Phase 2).

Gated by module `timetable` and feature flag `timetable` (both must be on);
permissions timetable.view / timetable.manage for staff, guardian links for
parents. It reads the core academic tables (branches, classes, sections,
subjects, class_subjects, staff, students, enrollments, guardians) with SQL
and imports nothing from other modules.
"""

from app.core.modules import Module
from app.modules.timetable import office, parent

router = office.router

module = Module(key="timetable", router=router)
# The parent's own view of this module's data: mounted by app.main at /api/v1/parent.
parent_router = parent.router
