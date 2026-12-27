"""Subject teaching assignments (permissions academics.view / academics.manage).

One subject teacher per section + subject; the class teacher stays on the section
(`PUT /sections/{id}/class-teacher`). Assignments are current-state config, so removing
one is a hard delete and changing the teacher updates the row in place — the audit_log
keeps both. A section outside the caller's branches answers 404, as do staff/subject
ids the caller cannot see; a visible teacher who cannot take the assignment (inactive,
another branch) or a subject the class does not teach answers 422.

The `teaching_assignments` flag gates the UI only; the API answers regardless
(staff-profile precedent). Module `students` still gates the router.
"""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel
from sqlalchemy import text

from app.core.locks import SHORT_LOCK_WAIT
from app.core.rbac import Access, OwnStaff, branch_in_scope, guard, not_found, require_staff
from app.core.tenancy import CurrentTenantDB
from app.modules.students.common import DENIED_RESP, conflicts, require_branch, scope_ids

router = APIRouter(tags=["students: teaching"], responses=DENIED_RESP)

VIEW = "academics.view"
MANAGE = "academics.manage"

_DUPLICATE = "this subject already has a teacher in this section"


class TeachingAssignmentOut(BaseModel):
    id: UUID
    staff_id: UUID
    staff_name: str
    staff_designation: str | None
    section_id: UUID
    section_name: str
    class_id: UUID
    class_name: str
    branch_id: UUID
    subject_id: UUID
    subject_name: str


class TeachingAssignmentCreate(BaseModel):
    staff_id: UUID
    section_id: UUID
    subject_id: UUID


class TeachingAssignmentReplace(BaseModel):
    staff_id: UUID


class MyClassTeacherOf(BaseModel):
    section_id: UUID
    section_name: str
    class_id: UUID
    class_name: str
    branch_id: UUID
    student_count: int  # enrolled in the current session


class MyClassesOut(BaseModel):
    """A teacher's own classes: class-teacher sections, then subject assignments."""

    class_teacher_of: list[MyClassTeacherOf]
    teaching: list[TeachingAssignmentOut]


_SELECT = (
    "SELECT ta.id, ta.staff_id, st.name AS staff_name, st.designation AS staff_designation,"
    " ta.section_id, sec.name AS section_name, c.id AS class_id, c.name AS class_name,"
    " c.branch_id, ta.subject_id, sub.name AS subject_name"
    " FROM teaching_assignments ta"
    " JOIN staff st ON st.id = ta.staff_id"
    " JOIN sections sec ON sec.id = ta.section_id"
    " JOIN classes c ON c.id = sec.class_id"
    " JOIN subjects sub ON sub.id = ta.subject_id"
)
_ORDER = " ORDER BY c.level_order, c.name, sec.name, sub.name, ta.id"


async def _section_class_branch(
    db: CurrentTenantDB, access: Access, section_id: UUID, key: str
) -> tuple[UUID, UUID]:
    """(class_id, branch_id) of a section, or 404 when missing / outside `key` branches."""
    row = (
        await db.session.execute(
            text(
                "SELECT c.id AS class_id, c.branch_id FROM sections sec"
                " JOIN classes c ON c.id = sec.class_id WHERE sec.id = :id"
            ),
            {"id": section_id},
        )
    ).first()
    if row is None:
        raise not_found("section")
    require_branch(access, key, row.branch_id, "section")
    return UUID(str(row.class_id)), UUID(str(row.branch_id))


async def _check_staff(
    db: CurrentTenantDB, access: Access, staff_id: UUID, branch_id: UUID
) -> None:
    """The teacher must be visible to the caller (else 404), active, and of the branch."""
    row = (
        await db.session.execute(
            text("SELECT branch_id, status FROM staff WHERE id = :id"), {"id": staff_id}
        )
    ).first()
    if row is None or not branch_in_scope(access, MANAGE, row.branch_id):
        raise not_found("staff")
    if UUID(str(row.branch_id)) != branch_id:
        raise HTTPException(status_code=422, detail="teacher must belong to the section's branch")
    if row.status != "active":
        raise HTTPException(status_code=422, detail="teacher must be active staff")


async def _check_subject(db: CurrentTenantDB, class_id: UUID, subject_id: UUID) -> None:
    """The subject must exist (else 404) and be taught in the section's class."""
    found = (
        await db.session.execute(text("SELECT 1 FROM subjects WHERE id = :id"), {"id": subject_id})
    ).first()
    if found is None:
        raise not_found("subject")
    taught = (
        await db.session.execute(
            text("SELECT 1 FROM class_subjects WHERE class_id = :c AND subject_id = :s"),
            {"c": class_id, "s": subject_id},
        )
    ).first()
    if taught is None:
        raise HTTPException(status_code=422, detail="subject is not taught in this class")


async def _one(db: CurrentTenantDB, assignment_id: UUID) -> TeachingAssignmentOut:
    row = (
        await db.session.execute(text(_SELECT + " WHERE ta.id = :id"), {"id": assignment_id})
    ).first()
    if row is None:  # deleted between the branch check and here; same answer either way
        raise not_found("teaching assignment")
    return TeachingAssignmentOut(**row._asdict())


async def _assignment_branch(
    db: CurrentTenantDB, access: Access, assignment_id: UUID
) -> tuple[UUID, UUID]:
    """(branch_id, current staff_id) of an assignment the caller may manage, else 404."""
    row = (
        await db.session.execute(
            text(
                "SELECT c.branch_id, ta.staff_id FROM teaching_assignments ta"
                " JOIN sections sec ON sec.id = ta.section_id"
                " JOIN classes c ON c.id = sec.class_id WHERE ta.id = :id"
            ),
            {"id": assignment_id},
        )
    ).first()
    if row is None:
        raise not_found("teaching assignment")
    require_branch(access, MANAGE, row.branch_id, "teaching assignment")
    return UUID(str(row.branch_id)), UUID(str(row.staff_id))


@router.get("/teaching-assignments", operation_id="listTeachingAssignments")
async def list_teaching_assignments(
    db: CurrentTenantDB,
    access: Annotated[Access, guard(VIEW)],
    section_id: UUID | None = None,
    staff_id: UUID | None = None,
) -> list[TeachingAssignmentOut]:
    if section_id is not None:
        await _section_class_branch(db, access, section_id, VIEW)
    if staff_id is not None:
        staff = (
            await db.session.execute(
                text("SELECT branch_id FROM staff WHERE id = :id"), {"id": staff_id}
            )
        ).first()
        if staff is None or not branch_in_scope(access, VIEW, staff.branch_id):
            raise not_found("staff")
    rows = (
        await db.session.execute(
            text(
                _SELECT + " WHERE (CAST(:scope AS uuid[]) IS NULL OR c.branch_id = ANY(:scope))"
                " AND (CAST(:sec AS uuid) IS NULL OR ta.section_id = :sec)"
                " AND (CAST(:stf AS uuid) IS NULL OR ta.staff_id = :stf)" + _ORDER
            ),
            {"scope": scope_ids(access, VIEW), "sec": section_id, "stf": staff_id},
        )
    ).all()
    return [TeachingAssignmentOut(**r._asdict()) for r in rows]


@router.post(
    "/teaching-assignments",
    status_code=201,
    operation_id="createTeachingAssignment",
    dependencies=[SHORT_LOCK_WAIT],
)
async def create_teaching_assignment(
    body: TeachingAssignmentCreate,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> TeachingAssignmentOut:
    class_id, branch_id = await _section_class_branch(db, access, body.section_id, MANAGE)
    await _check_staff(db, access, body.staff_id, branch_id)
    await _check_subject(db, class_id, body.subject_id)
    current = (
        await db.session.execute(
            text(
                "SELECT st.name FROM teaching_assignments ta"
                " JOIN staff st ON st.id = ta.staff_id"
                " WHERE ta.section_id = :sec AND ta.subject_id = :sub"
            ),
            {"sec": body.section_id, "sub": body.subject_id},
        )
    ).scalar_one_or_none()
    if current is not None:
        # Naming the current teacher needs view in the branch, not just manage.
        detail = (
            f"{current} already teaches this subject in this section"
            if branch_in_scope(access, VIEW, branch_id)
            else _DUPLICATE
        )
        raise HTTPException(status_code=409, detail=detail)
    with conflicts({"teaching_assignments_section_subject_key": _DUPLICATE}):
        new_id = (
            await db.session.execute(
                text(
                    "INSERT INTO teaching_assignments (staff_id, section_id, subject_id)"
                    " VALUES (:stf, :sec, :sub) RETURNING id"
                ),
                {"stf": body.staff_id, "sec": body.section_id, "sub": body.subject_id},
            )
        ).scalar_one()
    return await _one(db, new_id)


@router.get("/teaching-assignments/me", operation_id="getMyClasses")
async def get_my_classes(
    db: CurrentTenantDB, own: Annotated[OwnStaff, Depends(require_staff)]
) -> MyClassesOut:
    """Own linked record only, read-only. No id is accepted, so there is nothing to
    enumerate; unlinked logins (incl. parents) get 403 from require_staff."""
    teaching = (
        await db.session.execute(
            text(_SELECT + " WHERE ta.staff_id = :id" + _ORDER), {"id": own.staff_id}
        )
    ).all()
    sections = (
        await db.session.execute(
            text(
                "SELECT sec.id AS section_id, sec.name AS section_name,"
                " c.id AS class_id, c.name AS class_name, c.branch_id,"
                " (SELECT count(*) FROM enrollments e JOIN academic_sessions a"
                "   ON a.id = e.session_id AND a.is_current"
                "  WHERE e.section_id = sec.id AND e.status = 'enrolled') AS student_count"
                " FROM sections sec JOIN classes c ON c.id = sec.class_id"
                " WHERE sec.class_teacher_id = :id"
                " ORDER BY c.level_order, c.name, sec.name, sec.id"
            ),
            {"id": own.staff_id},
        )
    ).all()
    return MyClassesOut(
        class_teacher_of=[MyClassTeacherOf(**r._asdict()) for r in sections],
        teaching=[TeachingAssignmentOut(**r._asdict()) for r in teaching],
    )


@router.put(
    "/teaching-assignments/{assignment_id}",
    operation_id="replaceTeachingAssignment",
    dependencies=[SHORT_LOCK_WAIT],
)
async def replace_teaching_assignment(
    assignment_id: UUID,
    body: TeachingAssignmentReplace,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> TeachingAssignmentOut:
    """Change the teacher of a section + subject in one step (never left unassigned)."""
    branch_id, current_staff_id = await _assignment_branch(db, access, assignment_id)
    await _check_staff(db, access, body.staff_id, branch_id)
    if body.staff_id != current_staff_id:
        await db.session.execute(
            text("UPDATE teaching_assignments SET staff_id = :s WHERE id = :id"),
            {"s": body.staff_id, "id": assignment_id},
        )
    return await _one(db, assignment_id)


@router.delete(
    "/teaching-assignments/{assignment_id}",
    status_code=204,
    operation_id="deleteTeachingAssignment",
    dependencies=[SHORT_LOCK_WAIT],
)
async def delete_teaching_assignment(
    assignment_id: UUID, db: CurrentTenantDB, access: Annotated[Access, guard(MANAGE)]
) -> Response:
    await _assignment_branch(db, access, assignment_id)
    await db.session.execute(
        text("DELETE FROM teaching_assignments WHERE id = :id"), {"id": assignment_id}
    )
    return Response(status_code=204)
