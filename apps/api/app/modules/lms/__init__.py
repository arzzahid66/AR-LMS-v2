"""lms module: LMS basics — lessons with video/PDF links (Phase 3).

Gated by module `lms` and feature flag `lms_basics` (both must be
on; pilot-first). Teachers author lessons for a class + subject
they teach; the office writes anywhere in branch scope; only
published lessons reach parents (guardian links) and students
(their own record). Live classes, uploads, assessments and AI
features are later Phase 3 slices, not this one. It reads core
academic tables (classes, subjects, sections, teaching_assignments,
staff, students, enrollments, guardians) with SQL and imports
nothing from other modules.
"""

from app.core.modules import Module
from app.modules.lms import lessons, parent

router = lessons.router

module = Module(key="lms", router=router)
# The parent's own view of this module's data: mounted by app.main at /api/v1/parent.
parent_router = parent.router
