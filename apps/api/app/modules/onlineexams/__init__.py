"""onlineexams module: online exams/quiz from the question bank (Phase 3).

Gated by module `onlineexams` and flag `online_exams` (pilot-first).
Staff build a quiz from approved MCQ/true-false bank questions
(snapshotted, answer key never served); a parent runs the child's one
timed attempt on their phone and submit/expiry auto-marks it. Reads
core academic + qb tables with SQL; imports nothing from other modules.
"""

from app.core.modules import Module
from app.modules.onlineexams import parent, quizzes

router = quizzes.router
module = Module(key="onlineexams", router=router)
parent_router = parent.router
