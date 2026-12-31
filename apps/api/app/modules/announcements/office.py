"""Announcements: the office posts, parents and staff read what targets them (M5).

One target per announcement: `all` (whole school, or one branch), `class`, `section`, or
`role` (a role key of this school, optionally one branch). Class/section announcements
carry their derived branch, which is also the branch scope for view/manage: a branch-scoped
holder sees school-wide notices plus their branches, another branch's notice is 404, and
school-wide writes need an all-branches `announcements.manage` grant. A future `publish_at`
is scheduled: the office sees it, parents and the staff inbox do not, until the time passes.

Gated by module `announcements` (router mount) and feature flag `announcements` (here):
both must be on for the school. Permissions are the existing announcements.view / .manage;
the staff inbox needs only a linked staff record, like my-leave.

Create/replace/delete also queue/reconcile/cancel the generic phone push
(notifications.py) in the same transaction: exactly the logins that may read the
notice are rung at publish_at, never the author/editor.
"""

from datetime import datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import AfterValidator, BaseModel, StringConstraints, model_validator
from sqlalchemy import text

from app.core.flags import require_flag
from app.core.locks import SHORT_LOCK_WAIT
from app.core.rbac import (
    DENIED,
    Access,
    OwnStaff,
    branch_in_scope,
    guard,
    load_access,
    not_found,
    require_staff,
)
from app.core.schemas import ApiError
from app.core.tenancy import CurrentTenantDB
from app.modules.announcements.common import FLAG
from app.modules.announcements.notifications import (
    cancel_announcement_push,
    queue_announcement_push,
)

VIEW = "announcements.view"
MANAGE = "announcements.manage"

AudienceType = Literal["all", "class", "section", "role"]


def _no_nul(value: str) -> str:
    if "\x00" in value:  # Postgres text cannot hold it
        raise ValueError("must not contain a NUL character")
    return value


Title = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=200),
    AfterValidator(_no_nul),
]
Body = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=5000),
    AfterValidator(_no_nul),
]
RoleKey = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=100),
    AfterValidator(_no_nul),
]


def _aware(value: datetime) -> datetime:
    if value.tzinfo is None:
        raise ValueError("give publish_at with a timezone offset, e.g. 2026-12-28T09:00:00+05:00")
    return value


PublishAt = Annotated[datetime, AfterValidator(_aware)]


class AnnouncementIn(BaseModel):
    """Exactly the target fields of the chosen audience; the rest stay null. For class /
    section the branch (and class) is derived server-side, never sent."""

    title: Title
    body: Body
    audience_type: AudienceType
    branch_id: UUID | None = None
    class_id: UUID | None = None
    section_id: UUID | None = None
    audience_role: RoleKey | None = None
    publish_at: PublishAt | None = None  # null = publish now

    @model_validator(mode="after")
    def _shape(self) -> "AnnouncementIn":
        given = {
            "branch_id": self.branch_id,
            "class_id": self.class_id,
            "section_id": self.section_id,
            "audience_role": self.audience_role,
        }
        allowed = {
            "all": {"branch_id"},
            "class": {"class_id"},
            "section": {"section_id"},
            "role": {"branch_id", "audience_role"},
        }[self.audience_type]
        required = {
            "all": set(),
            "class": {"class_id"},
            "section": {"section_id"},
            "role": {"audience_role"},
        }[self.audience_type]
        for field, value in given.items():
            if value is not None and field not in allowed:
                raise ValueError(f"{field} must be null for a {self.audience_type} announcement")
            if value is None and field in required:
                raise ValueError(f"{field} is required for a {self.audience_type} announcement")
        return self


class AnnouncementOut(BaseModel):
    id: UUID
    title: str
    body: str
    audience_type: AudienceType
    branch_id: UUID | None
    branch_name: str | None
    class_id: UUID | None
    class_name: str | None
    section_id: UUID | None
    section_name: str | None
    audience_role: str | None
    publish_at: datetime
    is_published: bool
    created_at: datetime
    updated_at: datetime


class AnnouncementPage(BaseModel):
    items: list[AnnouncementOut]
    total: int
    page: int
    page_size: int


_SELECT = (
    "SELECT a.id, a.title, a.body, a.audience_type, a.branch_id, b.name AS branch_name,"
    " a.class_id, c.name AS class_name, a.section_id, sec.name AS section_name,"
    " a.audience_role, a.publish_at, a.publish_at <= now() AS is_published,"
    " a.created_at, a.updated_at"
    " FROM announcements a"
    " LEFT JOIN branches b ON b.id = a.branch_id"
    " LEFT JOIN classes c ON c.id = a.class_id"
    " LEFT JOIN sections sec ON sec.id = a.section_id"
)
_ORDER = " ORDER BY a.publish_at DESC, a.id DESC"
_COUNT = "SELECT count(*) FROM announcements a WHERE "
_OFFICE_WHERE = (
    "(a.branch_id IS NULL OR CAST(:scope AS uuid[]) IS NULL OR a.branch_id = ANY(:scope))"
    " AND (CAST(:aud AS text) IS NULL OR a.audience_type = :aud)"
    " AND (CAST(:branch AS uuid) IS NULL OR a.branch_id = :branch)"
)
_MINE_WHERE = (
    "a.publish_at <= now() AND ("
    " (a.audience_type = 'all' AND (a.branch_id IS NULL OR a.branch_id = :branch))"
    # A role notice narrowed to my branch needs the role held at that branch (or
    # all-branches): holding it only at another branch must not widen the audience.
    # A school-wide role notice reaches every holder of the role.
    " OR (a.audience_type = 'role' AND ((a.branch_id IS NULL"
    "       AND a.audience_role = ANY(CAST(:roles_any AS text[])))"
    "     OR (a.branch_id = :branch"
    "       AND a.audience_role = ANY(CAST(:roles_here AS text[]))))) "
    " OR (a.audience_type IN ('class', 'section') AND EXISTS ("
    "     SELECT 1 FROM sections sec WHERE"
    "       (sec.class_teacher_id = :staff OR EXISTS ("
    "         SELECT 1 FROM teaching_assignments ta"
    "         WHERE ta.section_id = sec.id AND ta.staff_id = :staff))"
    "       AND ((a.audience_type = 'section' AND a.section_id = sec.id)"
    "         OR (a.audience_type = 'class' AND a.class_id = sec.class_id)))))"
)

_RESP: dict[int | str, dict[str, object]] = {
    403: {"model": ApiError, "description": "Permission denied, or module/feature off"},
    404: {"model": ApiError, "description": "Not found (also outside your branches)"},
}

router = APIRouter(
    tags=["announcements"], responses=_RESP, dependencies=[Depends(require_flag(FLAG))]
)

Page = Annotated[int, Query(ge=1, le=10000)]
OfficePageSize = Annotated[int, Query(ge=1, le=200)]
InboxPageSize = Annotated[int, Query(ge=1, le=50)]


def _scope_ids(access: Access, key: str) -> list[UUID] | None:
    ids = access.allowed_branch_ids(key)
    return None if ids is None else sorted(ids)


def _sql(where: str) -> tuple[str, str]:
    """(list, count) SQL for one constant WHERE clause of this module; values stay bound."""
    return (
        _SELECT + " WHERE " + where + _ORDER + " LIMIT :n OFFSET :o",
        _COUNT + where,
    )


async def _page(
    db: CurrentTenantDB,
    sql: tuple[str, str],
    params: dict[str, Any],
    page: int,
    page_size: int,
) -> AnnouncementPage:
    total = (await db.session.execute(text(sql[1]), params)).scalar_one()
    rows = (
        await db.session.execute(
            text(sql[0]),
            {**params, "n": page_size, "o": (page - 1) * page_size},
        )
    ).all()
    return AnnouncementPage(
        items=[AnnouncementOut(**r._asdict()) for r in rows],
        total=int(total),
        page=page,
        page_size=page_size,
    )


_OFFICE_SQL = _sql(_OFFICE_WHERE)
_MINE_SQL = _sql(_MINE_WHERE)


async def _one(db: CurrentTenantDB, announcement_id: UUID) -> AnnouncementOut:
    row = (
        await db.session.execute(text(_SELECT + " WHERE a.id = :id"), {"id": announcement_id})
    ).first()
    if row is None:  # deleted between the scope check and here; same answer either way
        raise not_found("announcement")
    return AnnouncementOut(**row._asdict())


def _check_scope(access: Access, key: str, branch_id: UUID | None) -> None:
    """404 unless the caller may use `key` on a notice of this branch (None = school-wide).

    View: school-wide is visible to any view holder, a branch notice only in scope.
    Manage: school-wide needs an all-branches grant.
    """
    if branch_id is None:
        if key == MANAGE and access.allowed_branch_ids(MANAGE) is not None:
            raise not_found("announcement")
    elif not branch_in_scope(access, key, branch_id):
        raise not_found("announcement")


async def _get_visible(
    db: CurrentTenantDB, access: Access, announcement_id: UUID
) -> AnnouncementOut:
    """One statement, so the branch checked is the branch of the row returned — a
    concurrent retarget cannot slip another branch's notice past the scope check."""
    row = (
        await db.session.execute(text(_SELECT + " WHERE a.id = :id"), {"id": announcement_id})
    ).first()
    if row is None:
        raise not_found("announcement")
    _check_scope(access, VIEW, row.branch_id)
    return AnnouncementOut(**row._asdict())


async def _lock_visible(db: CurrentTenantDB, access: Access, announcement_id: UUID) -> None:
    """Lock the row and check manage scope on it, held until this request commits:
    a concurrent edit cannot move the notice to another branch (or school-wide)
    between the check and this request's update/delete."""
    row = (
        await db.session.execute(
            text("SELECT branch_id FROM announcements WHERE id = :id FOR UPDATE"),
            {"id": announcement_id},
        )
    ).first()
    if row is None:
        raise not_found("announcement")
    _check_scope(access, MANAGE, row.branch_id)


async def _resolve_target(
    db: CurrentTenantDB, access: Access, body: AnnouncementIn
) -> dict[str, Any]:
    """Validate the target and derive branch/class. Unknown or out-of-manage-scope ids are
    404 (no existence leak); an unknown role key and a branch-scoped school-wide post are
    422/403 — the caller's own input, nothing about other people's data."""
    target: dict[str, Any] = {
        "branch_id": None,
        "class_id": None,
        "section_id": None,
        "audience_role": None,
    }
    if body.audience_type in ("all", "role"):
        if body.branch_id is not None:
            found = (
                await db.session.execute(
                    text("SELECT 1 FROM branches WHERE id = :id"), {"id": body.branch_id}
                )
            ).first()
            if found is None or not branch_in_scope(access, MANAGE, body.branch_id):
                raise not_found("branch")
            target["branch_id"] = body.branch_id
        elif access.allowed_branch_ids(MANAGE) is not None:
            raise HTTPException(
                status_code=403,
                detail="only an all-branches manager can post a school-wide announcement",
            )
    if body.audience_type == "role":
        found = (
            await db.session.execute(
                text("SELECT 1 FROM roles WHERE key = :k"), {"k": body.audience_role}
            )
        ).first()
        if found is None:
            raise HTTPException(
                status_code=422, detail="audience_role is not a role in this school"
            )
        target["audience_role"] = body.audience_role
    if body.audience_type == "class":
        row = (
            await db.session.execute(
                text("SELECT branch_id FROM classes WHERE id = :id"), {"id": body.class_id}
            )
        ).first()
        if row is None or not branch_in_scope(access, MANAGE, row.branch_id):
            raise not_found("class")
        target.update(branch_id=row.branch_id, class_id=body.class_id)
    if body.audience_type == "section":
        row = (
            await db.session.execute(
                text(
                    "SELECT sec.class_id, c.branch_id FROM sections sec"
                    " JOIN classes c ON c.id = sec.class_id WHERE sec.id = :id"
                ),
                {"id": body.section_id},
            )
        ).first()
        if row is None or not branch_in_scope(access, MANAGE, row.branch_id):
            raise not_found("section")
        target.update(branch_id=row.branch_id, class_id=row.class_id, section_id=body.section_id)
    return target


@router.get("", operation_id="listAnnouncements")
async def list_announcements(
    db: CurrentTenantDB,
    access: Annotated[Access, guard(VIEW)],
    page: Page = 1,
    page_size: OfficePageSize = 50,
    audience_type: AudienceType | None = None,
    branch_id: UUID | None = None,
) -> AnnouncementPage:
    if branch_id is not None and not branch_in_scope(access, VIEW, branch_id):
        raise not_found("branch")
    return await _page(
        db,
        _OFFICE_SQL,
        {"scope": _scope_ids(access, VIEW), "aud": audience_type, "branch": branch_id},
        page,
        page_size,
    )


@router.post("", status_code=201, operation_id="createAnnouncement", dependencies=[SHORT_LOCK_WAIT])
async def create_announcement(
    body: AnnouncementIn, db: CurrentTenantDB, access: Annotated[Access, guard(MANAGE)]
) -> AnnouncementOut:
    target = await _resolve_target(db, access, body)
    new_id = (
        await db.session.execute(
            text(
                "INSERT INTO announcements"
                " (title, body, audience_type, branch_id, class_id, section_id, audience_role,"
                "  publish_at)"
                " VALUES (:title, :body, :aud, :branch_id, :class_id, :section_id,"
                "  :audience_role, coalesce(CAST(:publish_at AS timestamptz), now()))"
                " RETURNING id"
            ),
            {
                "title": body.title,
                "body": body.body,
                "aud": body.audience_type,
                "publish_at": body.publish_at,
                **target,
            },
        )
    ).scalar_one()
    await queue_announcement_push(db.session, new_id, access.user_id)
    return await _one(db, new_id)


@router.get("/mine", operation_id="listMyAnnouncements")
async def list_my_announcements(
    db: CurrentTenantDB,
    own: Annotated[OwnStaff, Depends(require_staff)],
    page: Page = 1,
    page_size: InboxPageSize = 20,
) -> AnnouncementPage:
    """A staff member's inbox: published notices targeted at them — whole school / their
    branch, a role they hold, or a class/section they teach. No permission needed (the
    teacher role holds none); an inactive staff record gets nothing."""
    if not own.active:
        raise HTTPException(status_code=403, detail=DENIED)
    access = await load_access(db.session, db.user_id)  # type: ignore[arg-type]
    return await _page(
        db,
        _MINE_SQL,
        {
            "branch": own.branch_id,
            # every role held anywhere (school-wide role notices), and the roles held
            # at my own branch or all-branches (branch-narrowed role notices)
            "roles_any": sorted({g.role_key for g in access.grants}),
            "roles_here": sorted(
                {
                    g.role_key
                    for g in access.grants
                    if g.branch_id is None or g.branch_id == own.branch_id
                }
            ),
            "staff": own.staff_id,
        },
        page,
        page_size,
    )


@router.get("/{announcement_id}", operation_id="getAnnouncement")
async def get_announcement(
    announcement_id: UUID, db: CurrentTenantDB, access: Annotated[Access, guard(VIEW)]
) -> AnnouncementOut:
    return await _get_visible(db, access, announcement_id)


@router.put(
    "/{announcement_id}", operation_id="replaceAnnouncement", dependencies=[SHORT_LOCK_WAIT]
)
async def replace_announcement(
    announcement_id: UUID,
    body: AnnouncementIn,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> AnnouncementOut:
    """Full replace; both the old and the new target must be in the caller's manage scope."""
    await _lock_visible(db, access, announcement_id)
    target = await _resolve_target(db, access, body)
    await db.session.execute(
        text(
            "UPDATE announcements SET title = :title, body = :body, audience_type = :aud,"
            " branch_id = :branch_id, class_id = :class_id, section_id = :section_id,"
            " audience_role = :audience_role,"
            " publish_at = coalesce(CAST(:publish_at AS timestamptz), publish_at)"
            " WHERE id = :id"
        ),
        {
            "id": announcement_id,
            "title": body.title,
            "body": body.body,
            "aud": body.audience_type,
            "publish_at": body.publish_at,
            **target,
        },
    )
    # Reconcile unsent push rows with the new target/time; a recipient
    # already rung is never re-rung by an edit (notifications.py).
    await queue_announcement_push(db.session, announcement_id, access.user_id)
    return await _one(db, announcement_id)


@router.delete(
    "/{announcement_id}",
    status_code=204,
    operation_id="deleteAnnouncement",
    dependencies=[SHORT_LOCK_WAIT],
)
async def delete_announcement(
    announcement_id: UUID, db: CurrentTenantDB, access: Annotated[Access, guard(MANAGE)]
) -> Response:
    await _lock_visible(db, access, announcement_id)
    await cancel_announcement_push(db.session, announcement_id)
    await db.session.execute(
        text("DELETE FROM announcements WHERE id = :id"), {"id": announcement_id}
    )
    return Response(status_code=204)
