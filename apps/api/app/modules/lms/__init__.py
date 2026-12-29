"""lms module: lessons with video/PDF links + live classes (Phase 3).

Gated by module `lms`; lessons additionally need flag `lms_basics`,
live classes flag `lms_live_classes` (each router checks its own;
pilot-first). Teachers author lessons / host live classes only for
classes, sections and subjects they teach; the office writes
anywhere in branch scope; only published lessons and a section's
upcoming live classes reach parents (guardian links) and students
(their own record), and a meeting link reaches families only inside
its join window. Uploads, assessments and AI features are other
Phase 3 slices. It reads core academic tables (classes, subjects,
sections, teaching_assignments, staff, students, enrollments,
guardians) with SQL and imports nothing from other modules.
"""

from fastapi import APIRouter

from app.core.modules import Module
from app.modules.lms import lessons, live, parent

router = APIRouter()
router.include_router(lessons.router)
router.include_router(live.router)

module = Module(key="lms", router=router)
# The parent's own view of this module's data: mounted by app.main at /api/v1/parent.
parent_router = parent.router
