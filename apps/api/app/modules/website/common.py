"""Shared shapes for the school website module (Phase 3).

Settings are one row per school; no row means the defaults below
(admissions closed, nothing published yet). Admissions are effectively
open only when the office switch is on AND today (the school's own
timezone) is inside the optional open/close dates.
"""

import re
from datetime import date, datetime
from typing import Annotated, Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import AfterValidator, BaseModel, model_validator
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

FLAG = "school_website"
VIEW = "website.view"
MANAGE = "website.manage"

Status = Literal["new", "contacted", "converted", "rejected"]
STATUSES: tuple[str, ...] = ("new", "contacted", "converted", "rejected")

_PHONE = re.compile(r"^\+?[0-9]{7,15}$")
_EMAIL = re.compile(r"^[^@\s]{1,64}@[^@\s]+\.[^@\s]{2,}$")


def _no_nul(value: str) -> str:
    if "\x00" in value:  # Postgres text cannot hold it
        raise ValueError("must not contain a NUL character")
    return value


def normalize_phone(value: str) -> str:
    """'+92 348-735 6993' -> '+923487356993'; anything else is refused."""
    cleaned = re.sub(r"[\s\-()]", "", _no_nul(value).strip())
    if not _PHONE.match(cleaned):
        raise ValueError("give a phone number with 7 to 15 digits, e.g. 0300 1234567")
    return cleaned


def _required(value: str, max_length: int) -> str:
    value = _no_nul(value).strip()
    if not value:
        raise ValueError("this field is required")
    if len(value) > max_length:
        raise ValueError(f"must be at most {max_length} characters")
    return value


def _optional(value: str | None, max_length: int) -> str | None:
    """Optional office text: blank (or whitespace) means "not set"."""
    if value is None:
        return None
    value = _no_nul(value).strip()
    if not value:
        return None
    if len(value) > max_length:
        raise ValueError(f"must be at most {max_length} characters")
    return value


def _contact_phone(value: str | None) -> str | None:
    if value is None or not value.strip():
        return None
    return normalize_phone(value)


def _contact_email(value: str | None) -> str | None:
    if value is None or not value.strip():
        return None
    email = _no_nul(value).strip().lower()
    if len(email) > 254 or not _EMAIL.match(email):
        raise ValueError("give a valid email address")
    return email


Headline = Annotated[str | None, AfterValidator(lambda v: _optional(v, 160))]
About = Annotated[str | None, AfterValidator(lambda v: _optional(v, 4000))]
ContactAddress = Annotated[str | None, AfterValidator(lambda v: _optional(v, 500))]
ContactPhone = Annotated[str | None, AfterValidator(_contact_phone)]
ContactEmail = Annotated[str | None, AfterValidator(_contact_email)]
ParentName = Annotated[str, AfterValidator(lambda v: _required(v, 120))]
ChildClass = Annotated[str, AfterValidator(lambda v: _required(v, 80))]
Message = Annotated[str | None, AfterValidator(lambda v: _optional(v, 2000))]
OfficeNote = Annotated[str | None, AfterValidator(lambda v: _optional(v, 2000))]
Phone = Annotated[str, AfterValidator(normalize_phone)]


class WebsiteSettingsIn(BaseModel):
    """The whole public page text, replaced in one save (office form)."""

    headline: Headline = None
    about: About = None
    admissions_open: bool = False
    admissions_opens_on: date | None = None
    admissions_closes_on: date | None = None
    contact_phone: ContactPhone = None
    contact_email: ContactEmail = None
    contact_address: ContactAddress = None

    @model_validator(mode="after")
    def _dates_in_order(self) -> "WebsiteSettingsIn":
        if (
            self.admissions_opens_on is not None
            and self.admissions_closes_on is not None
            and self.admissions_opens_on > self.admissions_closes_on
        ):
            raise ValueError("admissions cannot close before they open")
        return self


class WebsiteSettingsOut(WebsiteSettingsIn):
    admissions_open_now: bool  # switch on AND inside the dates (school timezone)


def admissions_open_now(settings: WebsiteSettingsIn, today: date) -> bool:
    if not settings.admissions_open:
        return False
    if settings.admissions_opens_on is not None and today < settings.admissions_opens_on:
        return False
    return not (settings.admissions_closes_on is not None and today > settings.admissions_closes_on)


async def school_today(session: AsyncSession) -> date:
    """Today in the school's timezone (tenants.timezone; RLS scopes the row)."""
    tz_name = (await session.execute(text("SELECT timezone FROM tenants"))).scalar_one_or_none()
    try:
        tz = ZoneInfo(tz_name or "Asia/Karachi")
    except (ZoneInfoNotFoundError, ValueError):
        tz = ZoneInfo("Asia/Karachi")
    return datetime.now(tz).date()


_SETTINGS_SQL = (
    "SELECT headline, about, admissions_open, admissions_opens_on, admissions_closes_on,"
    " contact_phone, contact_email, contact_address FROM school_website_settings"
)


async def load_settings(session: AsyncSession) -> WebsiteSettingsOut:
    row = (await session.execute(text(_SETTINGS_SQL))).first()
    settings = WebsiteSettingsIn(**row._asdict()) if row else WebsiteSettingsIn()
    return WebsiteSettingsOut(
        **settings.model_dump(),
        admissions_open_now=admissions_open_now(settings, await school_today(session)),
    )
