"""Permission catalog and the default system roles (RULES R2.2, R2.3).

The catalog lives in code, not in a table: `<area>.view` / `<area>.manage`, plus
EXTRA_PERMISSIONS. A role is a set of catalog keys; unknown keys are rejected
everywhere. Core areas are always on; module areas only matter while the module is enabled for the
school (the module router guard enforces that).
"""

CORE_AREAS = ("users", "roles", "branches", "sessions", "settings")
# Must match app.modules.REGISTRY keys (a test checks this; core can't import modules).
MODULE_AREAS = (
    "students",
    "attendance",
    "fees",
    "announcements",
    "diary",
    "timetable",
    "exams",
    "payroll",
    "idcards",
    "certificates",
    "syllabus",
    "chat",
    "namaz",
    "questionbank",
    "lms",
    "onlineexams",
    "aitutor",
    "website",
    "shop",
)
# Permission areas that live inside a module: area -> the module that must be on.
# (`students.*` is both an area and the module key; academics and staff ride on it.)
AREA_MODULE = {"academics": "students", "staff": "students"}
ACTIONS = ("view", "manage")
# Beyond view/manage: fees.reverse undoes money (reverse a payment, void a challan), so it is
# separate from fees.manage, which takes it. Not in the accountant's defaults.
# syllabus.write is the teacher's pen: topics/coverage only for their assigned
# class + subject, while syllabus.manage is the office (Phase 2 syllabus).
# diary.write is the teacher's pen: assignment-checked writes, while diary.manage
# is the office writing anywhere in branch scope (Phase 2 daily diary).
# exams.marks is the subject teacher's pen: bulk entry only for their assigned
# section + subject, while exams.manage is the office (Phase 2 exams).
# fees.waive asks for a discount; fees.approve decides one above the limit and sets the limit.
# idcards.scan is the gate pen: scan only; the card list/scan log stay
# behind idcards.view (not seeded to teachers: staff numbers/arrival times).
# chat.moderate is the office safety view: every conversation in branch
# scope, block/unblock, report queue. chat.view is the teacher's own
# inbox (send included); chat.manage is the office inbox + settings.
# namaz.view is the teacher's aggregate-only class summary (office must
# also enable it in namaz_settings); namaz.manage is the office switch.
# questionbank.approve decides a pending question (never the author's own);
# questionbank.manage is the teacher's pen (author + compose papers).
# lms.write is the teacher's pen: lessons only for their assigned
# class + subject, while lms.manage is the office (Phase 3 LMS basics).
# onlineexams.write is the teacher's pen: quizzes only for their assigned
# class + subject, while onlineexams.manage is the office (Phase 3 online exams).
# aitutor.view is aggregate usage only (never a child's question);
# aitutor.manage is the school's tutor off/on switch (Phase 3 AI tutor).
# Teachers hold both by default so a teacher can stop the tutor at once.
# website.view/manage are the office's public-page settings + admission
# inbox (parent phone numbers): admin/principal only by default, and
# school-wide only (Phase 3 school website).
# payroll.approve decides expenses; payroll.reverse undoes salary money (reverse a
# payment, cancel an approved expense). Neither is in the accountant's defaults:
# the person entering money does not approve or reverse it.
# shop.reverse undoes a POS sale (stock back, reason required); shop.manage runs
# the counter. Not in the accountant's defaults: the seller does not reverse
# their own sale (Phase 3 school shop).
EXTRA_PERMISSIONS = (
    "fees.reverse",
    "fees.waive",
    "fees.approve",
    "diary.write",
    "syllabus.write",
    "exams.marks",
    "payroll.approve",
    "payroll.reverse",
    "idcards.scan",
    "chat.moderate",
    "questionbank.approve",
    "lms.write",
    "onlineexams.write",
    "shop.reverse",
)

PERMISSIONS: tuple[str, ...] = (
    *(
        f"{area}.{action}"
        for area in (*CORE_AREAS, *MODULE_AREAS, *AREA_MODULE)
        for action in ACTIONS
    ),
    *EXTRA_PERMISSIONS,
)
PERMISSION_SET = frozenset(PERMISSIONS)

# Areas that configure the whole school: needing the permission through an all-branches
# assignment, never a branch-scoped one (a branch user must not edit shared settings).
SCHOOL_WIDE_AREAS = frozenset({"users", "roles", "sessions", "settings"})

ADMIN_KEY = "admin"  # always holds every permission, never editable (R2.2)
PARENT_KEY = "parent"  # never holds a permission: parents read through their guardian links

# key -> (display name, permissions). Seeded per school; all but admin are editable later.
SYSTEM_ROLES: dict[str, tuple[str, tuple[str, ...]]] = {
    "admin": ("Administrator", PERMISSIONS),
    "principal": ("Principal", PERMISSIONS),
    "accountant": (
        "Accountant",
        (
            "fees.view",
            "fees.manage",
            "fees.waive",
            "students.view",
            "academics.view",
            "payroll.view",
            "payroll.manage",
            "shop.view",
            "shop.manage",
        ),
    ),
    "teacher": (
        "Teacher",
        (
            "attendance.view",
            "attendance.manage",
            "students.view",
            "academics.view",
            "diary.view",
            "diary.write",
            "timetable.view",
            "exams.view",
            "exams.marks",
            "idcards.scan",
            "syllabus.view",
            "syllabus.write",
            "chat.view",
            "namaz.view",
            "questionbank.view",
            "questionbank.manage",
            "lms.view",
            "lms.write",
            "onlineexams.view",
            "onlineexams.write",
            "aitutor.view",
            "aitutor.manage",
        ),
    ),
    "parent": ("Parent", ()),
    "student": ("Student", ()),
}


def permission_module(key: str) -> str | None:
    """The module a permission depends on (None for core permissions)."""
    area = key.split(".", 1)[0]
    if area in AREA_MODULE:
        return AREA_MODULE[area]
    return area if area in MODULE_AREAS else None


def is_module_permission(key: str) -> bool:
    return permission_module(key) is not None
