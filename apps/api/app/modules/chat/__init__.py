"""chat module: in-app teacher-parent chat about one child (Phase 2).

Gated by module `chat` and feature flag `teacher_parent_chat` (both must
be on; parents also need `parent_portal`). Permissions chat.view (the
teacher's own inbox), chat.manage (office inbox + settings),
chat.moderate (every thread in branch scope, block, reports); parents
act through guardian links. It reads the core academic tables (students,
enrollments, sections, teaching_assignments, staff, guardians) with SQL
and imports nothing from other modules. No WhatsApp, no student chat,
text only in v1.
"""

from fastapi import APIRouter

from app.core.modules import Module
from app.modules.chat import groups, office, parent

router = APIRouter()
router.include_router(office.router)
router.include_router(groups.router)

module = Module(key="chat", router=router)
# The parent's own view of this module's data: mounted by app.main at /api/v1/parent.
parent_router = parent.router
