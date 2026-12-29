"""Module registry: every feature module, mounted once by app.main via mount_modules().

Keys match tenant_modules.module_key. Modules import only app.core, never each other.
"""

from app.core.modules import Module
from app.modules import (
    aitutor,
    announcements,
    attendance,
    certificates,
    chat,
    diary,
    exams,
    fees,
    idcards,
    lms,
    namaz,
    onlineexams,
    payroll,
    questionbank,
    shop,
    students,
    syllabus,
    timetable,
    website,
)

REGISTRY: tuple[Module, ...] = (
    students.module,
    attendance.module,
    fees.module,
    announcements.module,
    diary.module,
    timetable.module,
    exams.module,
    payroll.module,
    idcards.module,
    certificates.module,
    syllabus.module,
    chat.module,
    namaz.module,
    questionbank.module,
    shop.module,
    lms.module,
    onlineexams.module,
    aitutor.module,
    website.module,
)
