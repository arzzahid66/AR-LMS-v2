"""Staff records and profiles (permissions staff.view / staff.manage), branch-scoped.

A staff member may be linked to an existing login (users.id of the same school); linking does
not grant any role. Employee numbers are per school, auto-generated when blank. A linked
login can read its own profile (`/staff/me`); only the office edits records.

Masking (always on, not flag-gated): a caller with staff.view but not staff.manage in the
person's branch sees CNIC/phone/email masked and no address, in the list and the profile —
the same rule as guardian details. staff.manage in the branch, and the person themselves,
see full values. The `staff_profile` flag gates the profile pages in the UI only.
"""

from datetime import date, time
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import text

from app.core.rbac import Access, OwnStaff, branch_in_scope, guard, not_found, require_staff
from app.core.schemas import LocalTime
from app.core.tenancy import CurrentTenantDB
from app.modules.students.common import (
    DENIED_RESP,
    conflicts,
    free_number,
    require_branch,
    scope_ids,
    update_row,
)
from app.modules.students.people import _mask_email, _mask_tail

router = APIRouter(tags=["students: staff"], responses=DENIED_RESP)

VIEW = "staff.view"
MANAGE = "staff.manage"


class StaffListOut(BaseModel):
    """The lean list row: no address, no class-teacher summary."""

    id: UUID
    user_id: UUID | None
    branch_id: UUID
    employee_no: str
    name: str
    designation: str | None
    cnic: str | None
    phone: str | None
    email: str | None
    joined_on: date | None
    status: Literal["active", "inactive"]
    shift_start: time | None
    shift_end: time | None
    has_photo: bool = False  # list/profile avatar; bytes via staff_photo.py (R2)


class StaffOut(StaffListOut):
    address: str | None


class ClassTeacherOf(BaseModel):
    section_id: UUID
    section_name: str
    class_name: str


class TeachingOf(BaseModel):
    assignment_id: UUID
    section_id: UUID
    section_name: str
    class_id: UUID
    class_name: str
    subject_id: UUID
    subject_name: str


class StaffProfile(StaffOut):
    branch_name: str
    username: str | None  # linked login; null for view-only callers (often the phone)
    class_teacher_of: list[ClassTeacherOf]
    teaching: list[TeachingOf]  # subject assignments; the flag gates the UI only


class StaffPage(BaseModel):
    items: list[StaffListOut]
    total: int
    page: int
    page_size: int


class StaffCreate(BaseModel):
    branch_id: UUID
    name: str = Field(min_length=1, max_length=200)
    employee_no: str | None = Field(default=None, min_length=1, max_length=40)
    designation: str | None = Field(default=None, max_length=100)
    cnic: str | None = Field(default=None, max_length=20)
    phone: str | None = Field(default=None, max_length=30)
    email: str | None = Field(default=None, max_length=254)
    address: str | None = Field(default=None, max_length=500)
    joined_on: date | None = None
    user_id: UUID | None = None
    shift_start: LocalTime | None = None
    shift_end: LocalTime | None = None


class StaffUpdate(BaseModel):
    branch_id: UUID | None = None
    name: str | None = Field(default=None, min_length=1, max_length=200)
    employee_no: str | None = Field(default=None, min_length=1, max_length=40)
    designation: str | None = Field(default=None, max_length=100)
    cnic: str | None = Field(default=None, max_length=20)
    phone: str | None = Field(default=None, max_length=30)
    email: str | None = Field(default=None, max_length=254)
    address: str | None = Field(default=None, max_length=500)
    joined_on: date | None = None
    user_id: UUID | None = None
    status: Literal["active", "inactive"] | None = None
    shift_start: LocalTime | None = None
    shift_end: LocalTime | None = None


def _check_not_masked(values: dict[str, Any]) -> None:
    """A masked value (stars) must never be saved back over the real record. The UI
    never offers it, but a direct API caller copying a view-only response could."""
    for key in ("cnic", "phone", "email"):
        value = values.get(key)
        if isinstance(value, str) and "*" in value:
            raise HTTPException(status_code=422, detail=f"{key} looks masked; enter the full value")


def _check_shift(start: time | None, end: time | None) -> None:
    if start is not None and end is not None and end <= start:
        raise HTTPException(status_code=422, detail="shift_end must be after shift_start")


STAFF_CONFLICTS = {
    "staff_employee_no_key": "employee number already exists",
    "staff_user_key": "this login is already linked to another staff member",
    "sections_class_teacher_id_fkey": "staff member is a class teacher",
}

_ONE_SQL = (
    "SELECT id, user_id, branch_id, employee_no, name, designation, cnic, phone, email,"
    " joined_on, status, shift_start, shift_end, address,"
    " photo_storage_key IS NOT NULL AS has_photo FROM staff WHERE id = :id"
)
_PROFILE_SQL = (
    "SELECT s.id, s.user_id, s.branch_id, s.employee_no, s.name, s.designation, s.cnic,"
    " s.phone, s.email, s.joined_on, s.status, s.shift_start, s.shift_end, s.address,"
    " s.photo_storage_key IS NOT NULL AS has_photo,"
    " b.name AS branch_name, u.username FROM staff s"
    " JOIN branches b ON b.id = s.branch_id"
    " LEFT JOIN users u ON u.id = s.user_id WHERE s.id = :id"
)
_LIST_SQL = (
    "SELECT id, user_id, branch_id, employee_no, name, designation, cnic, phone, email,"
    " joined_on, status, shift_start, shift_end,"
    " photo_storage_key IS NOT NULL AS has_photo, count(*) OVER () AS total FROM staff"
    " WHERE (CAST(:q AS text) IS NULL OR name ILIKE :q OR employee_no ILIKE :q"
    # phone matching only where the caller may see the full phone (no probing)
    " OR (phone ILIKE :q"
    " AND (CAST(:mscope AS uuid[]) IS NULL OR branch_id = ANY(:mscope))))"
    " AND (CAST(:bid AS uuid) IS NULL OR branch_id = :bid)"
    " AND (CAST(:st AS text) IS NULL OR status = :st)"
    " AND (CAST(:scope AS uuid[]) IS NULL OR branch_id = ANY(:scope))"
    " ORDER BY name, id LIMIT :lim OFFSET :off"
)


def _masked(row: dict[str, Any], can_manage: bool) -> dict[str, Any]:
    """View-only callers (no staff.manage in the branch) see masked contact details."""
    if can_manage:
        return row
    out = {
        **row,
        "cnic": _mask_tail(row.get("cnic"), 1),
        "phone": _mask_tail(row.get("phone"), 3),
        "email": _mask_email(row.get("email")),
    }
    if "address" in out:
        out["address"] = None
    if "username" in out:
        out["username"] = None
    return out


async def _check_user(
    db: CurrentTenantDB, access: Access, user_id: UUID | None, branch_id: UUID
) -> None:
    """The login must exist and hold a role scoped to this branch (an all-branches role does not
    count), unless the caller can manage users there."""
    if user_id is None:
        return
    found = (
        await db.session.execute(text("SELECT 1 FROM users WHERE id = :id"), {"id": user_id})
    ).first()
    if found is None:
        raise HTTPException(status_code=422, detail="unknown user")
    if branch_in_scope(access, "users.manage", branch_id):
        return
    has_role = (
        await db.session.execute(
            text("SELECT 1 FROM user_roles WHERE user_id = :u AND branch_id = :b LIMIT 1"),
            {"u": user_id, "b": branch_id},
        )
    ).first()
    if has_role is None:
        raise HTTPException(status_code=422, detail="user has no role in this branch")


async def _staff(db: CurrentTenantDB, access: Access, staff_id: UUID, key: str) -> StaffOut:
    row = (
        await db.session.execute(
            text(_ONE_SQL),
            {"id": staff_id},
        )
    ).first()
    if row is None:
        raise not_found("staff")
    require_branch(access, key, row.branch_id, "staff")
    can_manage = branch_in_scope(access, MANAGE, row.branch_id)
    return StaffOut(**_masked(row._asdict(), can_manage))


async def _profile(db: CurrentTenantDB, staff_id: UUID, can_manage: bool) -> StaffProfile:
    row = (
        await db.session.execute(
            text(_PROFILE_SQL),
            {"id": staff_id},
        )
    ).first()
    if row is None:  # deleted between the branch check and here; same answer either way
        raise not_found("staff")
    sections = (
        await db.session.execute(
            text(
                "SELECT sec.id AS section_id, sec.name AS section_name, c.name AS class_name"
                " FROM sections sec JOIN classes c ON c.id = sec.class_id"
                " WHERE sec.class_teacher_id = :id ORDER BY c.name, sec.name, sec.id"
            ),
            {"id": staff_id},
        )
    ).all()
    teaching = (
        await db.session.execute(
            text(
                "SELECT ta.id AS assignment_id, ta.section_id, sec.name AS section_name,"
                " c.id AS class_id, c.name AS class_name,"
                " ta.subject_id, sub.name AS subject_name"
                " FROM teaching_assignments ta"
                " JOIN sections sec ON sec.id = ta.section_id"
                " JOIN classes c ON c.id = sec.class_id"
                " JOIN subjects sub ON sub.id = ta.subject_id"
                " WHERE ta.staff_id = :id"
                " ORDER BY c.level_order, c.name, sec.name, sub.name, ta.id"
            ),
            {"id": staff_id},
        )
    ).all()
    return StaffProfile(
        **_masked(row._asdict(), can_manage),
        class_teacher_of=[ClassTeacherOf(**s._asdict()) for s in sections],
        teaching=[TeachingOf(**t._asdict()) for t in teaching],
    )


@router.get("/staff", operation_id="listStaff")
async def list_staff(
    db: CurrentTenantDB,
    access: Annotated[Access, guard(VIEW)],
    q: Annotated[str | None, Field(max_length=100)] = None,
    branch_id: UUID | None = None,
    status: Literal["active", "inactive"] | None = None,
    page: Annotated[int, Field(ge=1)] = 1,
    page_size: Annotated[int, Field(ge=1, le=200)] = 50,
) -> StaffPage:
    params = {
        "q": f"%{q.strip()}%" if q and q.strip() else None,
        "bid": branch_id,
        "st": status,
        "scope": scope_ids(access, VIEW),
        "mscope": scope_ids(access, MANAGE),
        "lim": page_size,
        "off": (page - 1) * page_size,
    }
    rows = (
        await db.session.execute(
            text(_LIST_SQL),
            params,
        )
    ).all()
    return StaffPage(
        items=[
            StaffListOut(
                **_masked(
                    {k: v for k, v in r._asdict().items() if k != "total"},
                    branch_in_scope(access, MANAGE, r.branch_id),
                )
            )
            for r in rows
        ],
        total=rows[0].total if rows else 0,
        page=page,
        page_size=page_size,
    )


@router.post("/staff", status_code=201, operation_id="createStaff")
async def create_staff(
    body: StaffCreate, db: CurrentTenantDB, access: Annotated[Access, guard(MANAGE)]
) -> StaffOut:
    require_branch(access, MANAGE, body.branch_id, "branch")
    branch = (
        await db.session.execute(
            text("SELECT 1 FROM branches WHERE id = :id"), {"id": body.branch_id}
        )
    ).first()
    if branch is None:
        raise not_found("branch")
    _check_not_masked(body.model_dump())
    await _check_user(db, access, body.user_id, body.branch_id)
    _check_shift(body.shift_start, body.shift_end)
    employee_no = body.employee_no or await free_number(db, "employee", "EMP", "staff", 4)
    with conflicts(STAFF_CONFLICTS):
        new_id = (
            await db.session.execute(
                text(
                    "INSERT INTO staff (user_id, branch_id, employee_no, name, designation,"
                    " cnic, phone, email, address, joined_on, shift_start, shift_end) VALUES"
                    " (:user_id, :branch_id, :employee_no, :name, :designation, :cnic, :phone,"
                    " :email, :address, :joined_on, :shift_start, :shift_end) RETURNING id"
                ),
                {**body.model_dump(exclude={"employee_no"}), "employee_no": employee_no},
            )
        ).scalar_one()
    return await _staff(db, access, new_id, MANAGE)


@router.get("/staff/me", operation_id="getMyStaffProfile")
async def get_my_staff_profile(
    db: CurrentTenantDB, own: Annotated[OwnStaff, Depends(require_staff)]
) -> StaffProfile:
    """Own linked record only, read-only, unmasked. No id is accepted, so there is
    nothing to enumerate; unlinked logins (incl. parents) get 403 from require_staff."""
    return await _profile(db, own.staff_id, can_manage=True)


@router.get("/staff/{staff_id}", operation_id="getStaff")
async def get_staff(
    staff_id: UUID, db: CurrentTenantDB, access: Annotated[Access, guard(VIEW)]
) -> StaffProfile:
    current = await _staff(db, access, staff_id, VIEW)  # 404 outside the caller's branches
    return await _profile(
        db, staff_id, can_manage=branch_in_scope(access, MANAGE, current.branch_id)
    )


@router.patch("/staff/{staff_id}", operation_id="updateStaff")
async def update_staff(
    staff_id: UUID,
    body: StaffUpdate,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> StaffOut:
    current = await _staff(db, access, staff_id, MANAGE)
    changes = body.model_dump(exclude_unset=True)
    _check_not_masked(changes)
    if changes.get("branch_id") is not None:
        require_branch(access, MANAGE, changes["branch_id"], "branch")
        branch = (
            await db.session.execute(
                text("SELECT 1 FROM branches WHERE id = :id"), {"id": changes["branch_id"]}
            )
        ).first()
        if branch is None:
            raise not_found("branch")
    for required in ("name", "employee_no", "branch_id", "status"):
        if required in changes and changes[required] is None:
            raise HTTPException(status_code=422, detail=f"{required} cannot be empty")
    _check_shift(
        changes.get("shift_start", current.shift_start),
        changes.get("shift_end", current.shift_end),
    )
    branch_id = changes.get("branch_id") or current.branch_id
    if "user_id" in changes or branch_id != current.branch_id:  # a move re-checks the login
        await _check_user(db, access, changes.get("user_id", current.user_id), branch_id)
    if changes:
        with conflicts(STAFF_CONFLICTS):
            await update_row(db, "staff", staff_id, changes)
    return await _staff(db, access, staff_id, MANAGE)
