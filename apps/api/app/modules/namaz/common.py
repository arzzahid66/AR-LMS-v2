"""Shared namaz-tracker rules: prayers, week/streak math, settings.

Respectful by design: a parent logs their own child's prayers, the
summary is gentle (counts and a streak, never a comparison or
ranking), and teachers only ever see an aggregate for their own
section, only when the school office turns that on and at least
five families are taking part (below that, all numbers are
suppressed so a small section can never reveal one child). No religious
ruling content anywhere in this module.
"""

from datetime import date, timedelta
from typing import Literal
from uuid import UUID

from fastapi import HTTPException
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.ratelimit import FixedWindowLimiter
from app.core.tenancy import CurrentTenantDB

FLAG = "namaz_tracker"
VIEW = "namaz.view"  # teacher: aggregate class summary (if office enables)
MANAGE = "namaz.manage"  # office: settings; summary for any in-scope section

Prayer = Literal["fajr", "zuhr", "asr", "maghrib", "isha"]
Status = Literal["prayed", "missed", "qaza"]
PRAYERS: tuple[Prayer, ...] = ("fajr", "zuhr", "asr", "maghrib", "isha")
# A day is complete when all five are marked prayed or qaza.
COMPLETE_STATUSES = frozenset({"prayed", "qaza"})
# Parents may log today and the past 7 days (school-local), never future.
BACKFILL_DAYS = 7
STREAK_LOOKBACK_DAYS = 366
# Teacher aggregate privacy floor: below this many participating
# students every section number is suppressed (security S1).
MIN_PARTICIPATING = 5
# Per (tenant, user), in-process like chat's limiter (security S2):
# writes share one 30/min bucket; class-summary polling is looser.
WRITE_LIMITER = FixedWindowLimiter(limit=30, window_seconds=60)
SUMMARY_LIMITER = FixedWindowLimiter(limit=60, window_seconds=60)

RESP: dict[int | str, dict[str, object]] = {
    403: {"description": "Permission denied, or module/feature off"},
    404: {"description": "Not found (also outside your scope / not your child)"},
    422: {"description": "Invalid date or entries"},
    429: {"description": "Too many requests; wait a minute and retry"},
}


def check_rate_limit(db: CurrentTenantDB, limiter: FixedWindowLimiter, detail: str) -> None:
    """429 (plain, with Retry-After) past the per-(tenant, user) cap."""
    key = f"{db.tenant_id}:{db.user_id}"
    if not limiter.allow(key):
        raise HTTPException(
            status_code=429,
            detail=detail,
            headers={"Retry-After": str(limiter.retry_after(key))},
        )


class NamazEntryIn(BaseModel):
    prayer: Prayer
    status: Status


class NamazDayIn(BaseModel):
    # In the body, never the URL path, so access logs carry no log date.
    log_date: date
    entries: list[NamazEntryIn] = Field(min_length=1, max_length=5)

    @model_validator(mode="after")
    def _unique_prayers(self) -> "NamazDayIn":
        prayers = [e.prayer for e in self.entries]
        if len(set(prayers)) != len(prayers):
            raise ValueError("each prayer may appear once")
        return self


class NamazClearIn(BaseModel):
    log_date: date  # body only, as above
    prayers: list[Prayer] = Field(min_length=1, max_length=5)

    @model_validator(mode="after")
    def _unique_prayers(self) -> "NamazClearIn":
        if len(set(self.prayers)) != len(self.prayers):
            raise ValueError("each prayer may appear once")
        return self


class NamazEntryOut(BaseModel):
    prayer: Prayer
    status: Status


class NamazDayOut(BaseModel):
    date: date
    entries: list[NamazEntryOut]  # prayer order; unlogged prayers absent


class NamazSettingsIn(BaseModel):
    teacher_summary_enabled: bool


class NamazSettingsOut(BaseModel):
    teacher_summary_enabled: bool


async def school_today(session: AsyncSession) -> date:
    """Today in the school's timezone (tenants.timezone), never the server's."""
    today: date = (
        await session.execute(text("SELECT (now() AT TIME ZONE timezone)::date FROM tenants"))
    ).scalar_one()
    return today


async def teacher_summary_enabled(session: AsyncSession) -> bool:
    """No settings row = off (the default a school starts with)."""
    value = (
        await session.execute(text("SELECT teacher_summary_enabled FROM namaz_settings"))
    ).scalar_one_or_none()
    return bool(value)


def week_range(day: date) -> tuple[date, date]:
    """Monday..Sunday of the week containing `day`."""
    monday = day - timedelta(days=day.weekday())
    return monday, monday + timedelta(days=6)


def month_range(day: date) -> tuple[date, date]:
    first = day.replace(day=1)
    next_month = (first + timedelta(days=32)).replace(day=1)
    return first, next_month - timedelta(days=1)


def complete_days(rows: list[tuple[date, str, str]]) -> set[date]:
    """Days where all five prayers are marked prayed or qaza.

    `rows` are (log_date, prayer, status) of live (uncleared) entries.
    """
    by_day: dict[date, dict[str, str]] = {}
    for log_date, prayer, status in rows:
        by_day.setdefault(log_date, {})[prayer] = status
    return {
        day
        for day, entries in by_day.items()
        if len(entries) == len(PRAYERS)
        and all(status in COMPLETE_STATUSES for status in entries.values())
    }


def compute_streak(complete: set[date], today: date) -> int:
    """Consecutive complete days ending today, or yesterday if today is
    not complete yet (an unfinished today never breaks the streak)."""
    cursor = today if today in complete else today - timedelta(days=1)
    streak = 0
    while cursor in complete:
        streak += 1
        cursor -= timedelta(days=1)
    return streak


def day_out(day: date, entries: dict[str, str]) -> NamazDayOut:
    return NamazDayOut(
        date=day,
        entries=[
            NamazEntryOut(prayer=prayer, status=entries[prayer])
            for prayer in PRAYERS
            if prayer in entries
        ],
    )


async def load_day(session: AsyncSession, student_id: UUID, day: date) -> NamazDayOut:
    rows = (
        await session.execute(
            text(
                "SELECT prayer, status FROM namaz_logs"
                " WHERE student_id = :s AND log_date = :d AND status IS NOT NULL"
            ),
            {"s": student_id, "d": day},
        )
    ).all()
    return day_out(day, {r.prayer: r.status for r in rows})
