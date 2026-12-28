"""namaz module: a parent's gentle prayer log for their child (Phase 2).

Gated by module `namaz` and feature flag `namaz_tracker` (both must be
on; parents also need `parent_portal`). Opt-in per school, respectful:
no religious ruling content, no shaming, no ranking. Permissions
namaz.view (teacher aggregate class summary, only when the office
enables it) and namaz.manage (office settings); parents act through
guardian links. It reads the core academic tables (students,
enrollments, sections, classes, teaching_assignments, staff,
guardians) with SQL and imports nothing from other modules.
"""

from app.core.modules import Module
from app.modules.namaz import office, parent

router = office.router

module = Module(key="namaz", router=router)
# The parent's own view of this module's data: mounted by app.main at /api/v1/parent.
parent_router = parent.router
