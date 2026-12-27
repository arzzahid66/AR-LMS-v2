"""announcements module: office notices targeted at all / a class / a section / a role,
read by the parents and staff they target (M5). Gated by module `announcements` and
feature flag `announcements` (both must be on); permissions announcements.view / .manage
for the office, guardian links for parents, a linked staff record for the staff inbox.

It reads the core academic tables (branches, classes, sections, students, enrollments,
guardians) with SQL and imports nothing from other modules.
"""

from app.core.modules import Module
from app.modules.announcements import office, parent

router = office.router

module = Module(key="announcements", router=router)
# The parent's own view of this module's data: mounted by app.main at /api/v1/parent.
parent_router = parent.router
