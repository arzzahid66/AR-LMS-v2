"""syllabus module: class syllabus topics + per-section coverage (Phase 2).

Gated by module `syllabus` and feature flag `class_syllabus` (both must be
on); permissions syllabus.view / syllabus.write / syllabus.manage for staff,
guardian links for parents. It reads the core academic tables (classes,
sections, subjects, class_subjects, teaching_assignments, students,
enrollments, guardians) with SQL and imports nothing from other modules.
"""

from app.core.modules import Module
from app.modules.syllabus import office, parent

router = office.router

module = Module(key="syllabus", router=router)
# The parent's own view of this module's data: mounted by app.main at /api/v1/parent.
parent_router = parent.router
