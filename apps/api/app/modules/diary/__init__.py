"""diary module: daily homework diary, one entry per section + subject + day (Phase 2).

Gated by module `diary` and feature flag `daily_diary` (both must be on);
permissions diary.view / diary.write / diary.manage for staff, guardian links
for parents. It reads the core academic tables (branches, classes, sections,
subjects, teaching_assignments, students, enrollments, guardians) with SQL and
imports nothing from other modules.
"""

from app.core.modules import Module
from app.modules.diary import office, parent

router = office.router

module = Module(key="diary", router=router)
# The parent's own view of this module's data: mounted by app.main at /api/v1/parent.
parent_router = parent.router
