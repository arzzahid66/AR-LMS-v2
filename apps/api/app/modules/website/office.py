"""Office side of the school website: page settings + admission inbox.

Gated by module `website` (router mount) and flag `school_website`
(here); website.view reads, website.manage edits/decides. Both need a
school-wide (all-branches) grant: the public page and its inbox belong
to the whole school, and the inbox holds parent phone numbers, so
teachers/accountants hold neither permission by default; a view-only
caller sees those numbers masked. Converting an
inquiry is a status + office note only in v1 — no student row is
created; the office admits the child through Students as today.
"""

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Response
from pydantic import BaseModel, model_validator
from sqlalchemy import text

from app.core.flags import require_flag
from app.core.identity import mask_tail
from app.core.parents import no_store
from app.core.rbac import Access, guard, not_found
from app.core.schemas import ApiError
from app.core.tenancy import CurrentTenantDB
from app.modules.website.common import (
    FLAG,
    MANAGE,
    STATUSES,
    VIEW,
    OfficeNote,
    Status,
    WebsiteSettingsIn,
    WebsiteSettingsOut,
    load_settings,
)

_RESP: dict[int | str, dict[str, object]] = {
    403: {"model": ApiError, "description": "Permission denied, or module/feature off"},
    404: {"model": ApiError, "description": "Not found"},
}

router = APIRouter(tags=["website"], responses=_RESP, dependencies=[Depends(require_flag(FLAG))])

# School-wide: a branch-scoped grant must not edit the public page or
# read every parent's phone number.
ViewAccess = Annotated[Access, guard(VIEW, school_wide=True)]
ManageAccess = Annotated[Access, guard(MANAGE, school_wide=True)]


@router.get("")
async def module_info(_: ViewAccess) -> dict[str, str]:
    return {"module": "website"}


@router.get("/settings")
async def get_settings(
    db: CurrentTenantDB, _: ViewAccess, response: Response
) -> WebsiteSettingsOut:
    no_store(response)
    return await load_settings(db.session)


@router.put("/settings")
async def put_settings(
    body: WebsiteSettingsIn, db: CurrentTenantDB, _: ManageAccess, response: Response
) -> WebsiteSettingsOut:
    """Replace the public page text in one save (blank fields clear)."""
    no_store(response)
    await db.session.execute(
        text(
            "INSERT INTO school_website_settings (tenant_id, headline, about,"
            " admissions_open, admissions_opens_on, admissions_closes_on,"
            " contact_phone, contact_email, contact_address)"
            " VALUES (current_setting('app.tenant_id')::uuid, :headline, :about,"
            " :admissions_open, :admissions_opens_on, :admissions_closes_on,"
            " :contact_phone, :contact_email, :contact_address)"
            " ON CONFLICT (tenant_id) DO UPDATE SET headline = EXCLUDED.headline,"
            " about = EXCLUDED.about, admissions_open = EXCLUDED.admissions_open,"
            " admissions_opens_on = EXCLUDED.admissions_opens_on,"
            " admissions_closes_on = EXCLUDED.admissions_closes_on,"
            " contact_phone = EXCLUDED.contact_phone,"
            " contact_email = EXCLUDED.contact_email,"
            " contact_address = EXCLUDED.contact_address"
        ),
        body.model_dump(),
    )
    return await load_settings(db.session)


class InquiryOut(BaseModel):
    id: UUID
    parent_name: str
    phone: str  # masked in the inbox unless website.manage (school-wide)
    child_class: str
    message: str | None
    status: Status
    office_note: str | None
    consent_at: datetime
    created_at: datetime
    updated_at: datetime


class InboxOut(BaseModel):
    items: list[InquiryOut]
    counts: dict[str, int]  # every status, so the office sees the queue at a glance


@router.get("/inquiries")
async def list_inquiries(
    db: CurrentTenantDB,
    access: ViewAccess,
    response: Response,
    status: Annotated[Status | Literal["all"], Query()] = "all",
) -> InboxOut:
    """Newest first, capped; counts cover the whole inbox, not the page.

    website.view without school-wide website.manage sees the parent's phone
    masked (same rule as guardian/user contact details); the manage caller
    who works the inbox — and the PATCH answer — stay whole."""
    no_store(response)
    rows = (
        await db.session.execute(
            text(
                "SELECT id, parent_name, phone, child_class, message, status, office_note,"
                " consent_at, created_at, updated_at FROM admission_inquiries"
                " WHERE (:status = 'all' OR status = :status)"
                " ORDER BY created_at DESC, id DESC LIMIT 200"
            ),
            {"status": status},
        )
    ).all()
    count_rows = (
        await db.session.execute(
            text("SELECT status, count(*) AS n FROM admission_inquiries GROUP BY status")
        )
    ).all()
    counts = {s: 0 for s in STATUSES}
    counts.update({r.status: r.n for r in count_rows})
    whole = access.has_global(MANAGE)
    items = [
        InquiryOut(**{**r._asdict(), "phone": r.phone if whole else mask_tail(r.phone, 3)})
        for r in rows
    ]
    return InboxOut(items=items, counts=counts)


class InquiryUpdateIn(BaseModel):
    status: Status | None = None
    office_note: OfficeNote = None
    # Distinguishes "leave the note" (field absent) from "clear it" (blank).
    clear_note: bool = False

    @model_validator(mode="after")
    def _something_changes(self) -> "InquiryUpdateIn":
        if self.status is None and self.office_note is None and not self.clear_note:
            raise ValueError("give a status or an office note")
        return self


@router.patch("/inquiries/{inquiry_id}")
async def update_inquiry(
    inquiry_id: UUID,
    body: InquiryUpdateIn,
    db: CurrentTenantDB,
    _: ManageAccess,
    response: Response,
) -> InquiryOut:
    """Move an inquiry along (new/contacted/converted/rejected) + note.

    Converted only records the outcome here; admitting the child stays
    the normal Students flow, so no half-made student row can appear.
    """
    no_store(response)
    row = (
        await db.session.execute(
            text(
                "UPDATE admission_inquiries SET"
                " status = coalesce(:status, status),"
                " office_note = CASE WHEN :clear_note THEN NULL"
                " ELSE coalesce(:office_note, office_note) END"
                " WHERE id = :id RETURNING id, parent_name, phone, child_class, message,"
                " status, office_note, consent_at, created_at, updated_at"
            ),
            {
                "id": inquiry_id,
                "status": body.status,
                "office_note": body.office_note,
                "clear_note": body.clear_note,
            },
        )
    ).first()
    if row is None:  # another school's inquiry is simply not here (RLS)
        raise not_found("inquiry")
    return InquiryOut(**row._asdict())
