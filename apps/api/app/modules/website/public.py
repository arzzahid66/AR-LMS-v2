"""Public school page + admission inquiry form: no login (Phase 3).

Mounted by app.main at /api/v1/website behind the public module + flag
guards, on the school's own host (tenant from the host/custom domain,
or the slug on shared hosts; RLS does the isolation — certificate
verification precedent). The page carries only the school's own name,
logo, colours and the office-published text/contact: no platform
branding, no student/staff data. The inquiry form needs no account;
it is honeypot + rate-limited (per visitor, per phone, per school)
and refuses while admissions are closed. Writes stamp the anonymous
actor, like failed-login counters.
"""

import hashlib
from datetime import date
from typing import Literal

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import text

from app.core.colors import BRAND_COLOR_DEFAULTS
from app.core.logo import logo_url
from app.core.parents import no_store
from app.core.ratelimit import FixedWindowLimiter
from app.core.schemas import ApiError
from app.core.tenancy import ANONYMOUS_ACTOR, PublicTenantDB, act_as, client_ip
from app.modules.website.common import (
    ChildClass,
    Message,
    ParentName,
    Phone,
    load_settings,
)
from app.modules.website.notifications import enqueue_inquiry_push

router = APIRouter(
    tags=["website: public"],
    responses={
        403: {"model": ApiError, "description": "Module/feature off for this school"},
        409: {"model": ApiError, "description": "Admissions are closed"},
        429: {"model": ApiError, "description": "Too many inquiries; try again later"},
    },
)

# A parent sends one inquiry; these brakes only stop form flooding.
# Per visitor address (shared addresses exist, so not too tight),
# per phone number (one family, a few children), per school (bound on
# rotating-address floods; a real admissions rush stays under it).
IP_LIMITER = FixedWindowLimiter(limit=5, window_seconds=3600)
PHONE_LIMITER = FixedWindowLimiter(limit=3, window_seconds=86400)
SCHOOL_LIMITER = FixedWindowLimiter(limit=60, window_seconds=3600)


class PublicPageOut(BaseModel):
    school_name: str
    short_name: str
    logo_url: str | None
    primary_color: str
    gradient_color: str
    headline: str | None
    about: str | None
    admissions_open: bool  # effective: switch on AND inside the dates
    admissions_opens_on: date | None
    admissions_closes_on: date | None
    contact_phone: str | None
    contact_email: str | None
    contact_address: str | None


@router.get("/public", operation_id="websitePublicPage")
async def public_page(db: PublicTenantDB, response: Response) -> PublicPageOut:
    no_store(response)
    row = (
        await db.session.execute(
            text(
                "SELECT t.name, coalesce(b.short_name, t.name) AS short_name,"
                " b.logo_key AS legacy_logo_url, l.sha256 AS logo_sha,"
                " coalesce(b.primary_color, :d_primary) AS primary_color,"
                " coalesce(b.gradient_color, :d_gradient) AS gradient_color"
                " FROM tenants t LEFT JOIN tenant_branding b ON b.tenant_id = t.id"
                " LEFT JOIN tenant_logo l ON l.tenant_id = t.id"
            ),
            {
                "d_primary": BRAND_COLOR_DEFAULTS["primary_color"],
                "d_gradient": BRAND_COLOR_DEFAULTS["gradient_color"],
            },
        )
    ).one()  # RLS: only the resolved school's row can come back
    settings = await load_settings(db.session)
    return PublicPageOut(
        school_name=row.name,
        short_name=row.short_name,
        logo_url=logo_url(row.logo_sha) if row.logo_sha else row.legacy_logo_url,
        primary_color=row.primary_color,
        gradient_color=row.gradient_color,
        headline=settings.headline,
        about=settings.about,
        admissions_open=settings.admissions_open_now,
        admissions_opens_on=settings.admissions_opens_on,
        admissions_closes_on=settings.admissions_closes_on,
        contact_phone=settings.contact_phone,
        contact_email=settings.contact_email,
        contact_address=settings.contact_address,
    )


class InquiryIn(BaseModel):
    parent_name: ParentName
    phone: Phone
    child_class: ChildClass
    message: Message = None
    # Privacy consent is required and stored as consent_at; anything but
    # an explicit true is a plain 422, never a silent assumption.
    consent: Literal[True]
    # Honeypot: humans never see or fill this field; bots do. A filled
    # honeypot gets the same success answer and no row is written.
    website_url: str = Field(default="", max_length=500)


class InquiryReceivedOut(BaseModel):
    received: bool


@router.post("/public/inquiries", status_code=201, operation_id="websiteSubmitInquiry")
async def submit_inquiry(
    body: InquiryIn, request: Request, db: PublicTenantDB, response: Response
) -> InquiryReceivedOut:
    no_store(response)
    phone_key = hashlib.sha256(body.phone.encode()).hexdigest()
    ip_key = f"website-ip:{db.tenant_id}:{client_ip(request)}"
    phone_limit_key = f"website-phone:{db.tenant_id}:{phone_key}"
    school_key = f"website-school:{db.tenant_id}"
    keys = ((IP_LIMITER, ip_key), (PHONE_LIMITER, phone_limit_key), (SCHOOL_LIMITER, school_key))
    if not all(limiter.check(key) for limiter, key in keys):
        retry = max(limiter.retry_after(key) for limiter, key in keys)
        raise HTTPException(
            status_code=429,
            detail="too many inquiries from here; please wait and try again, or call the school",
            headers={"Retry-After": str(retry)},
        )
    # Visitor + school brakes count every attempt (floods, honeypot bots);
    # the phone quota only counts accepted inquiries, so a closed-window
    # or bot attempt never burns a real family's allowance.
    IP_LIMITER.record(ip_key)
    SCHOOL_LIMITER.record(school_key)
    if body.website_url.strip():
        return InquiryReceivedOut(received=True)  # honeypot: fake success, no row
    settings = await load_settings(db.session)
    if not settings.admissions_open_now:
        raise HTTPException(status_code=409, detail="admissions are closed")
    PHONE_LIMITER.record(phone_limit_key)
    await act_as(db.session, ANONYMOUS_ACTOR)
    inquiry_id = (
        await db.session.execute(
            text(
                "INSERT INTO admission_inquiries"
                " (parent_name, phone, child_class, message, consent_at)"
                " VALUES (:parent_name, :phone, :child_class, :message, now())"
                " RETURNING id"
            ),
            {
                "parent_name": body.parent_name,
                "phone": body.phone,
                "child_class": body.child_class,
                "message": body.message,
            },
        )
    ).scalar_one()
    # Ring the office (generic push, no parent data) in the same
    # transaction: an accepted inquiry is never silently inbox-only.
    # The honeypot return above never reaches here.
    await enqueue_inquiry_push(db.session, inquiry_id)
    return InquiryReceivedOut(received=True)
