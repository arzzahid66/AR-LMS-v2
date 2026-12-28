"""aitutor module: AI tutor chatbot v1 (Phase 3).

Gated by module `aitutor` and feature flag `ai_tutor` (both must be
on; pilot-first), parents also need `parent_portal`. Rule-based
extractive answers only from the child's current class's published
lessons, active syllabus topics and approved question-bank topics —
no external AI key, no answer keys, honest not-in-material fallback,
medical/religious-ruling guardrails, per-student/asker/school daily
limits on an insert-only usage/cost ledger (0 cost). Teachers view
aggregate usage and can switch the tutor off for the school. It
reads core academic tables plus lms_lessons / syllabus_topics /
qb_questions with SQL and imports nothing from other modules.
"""

from app.core.modules import Module
from app.modules.aitutor import parent, tutor

router = tutor.router

module = Module(key="aitutor", router=router)
# The parent's own view of this module's data: mounted by app.main at /api/v1/parent.
parent_router = parent.router
