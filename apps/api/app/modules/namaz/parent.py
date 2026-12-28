"""A parent's namaz log for a linked child.

Mounted by app.main at /api/v1/parent behind module `namaz` and flag
`parent_portal`; the `namaz_tracker` flag is required here too. What a
parent may read or write is decided by their guardian links (MyChild)
on every request: another family's child answers 404. Entries may be
logged for today and the past 7 days (school-local), never the
future; clearing is allowed for any past day (removing sensitive data
should never be time-barred) and scrubs the stored status. The log
date travels in the request body, never the URL path, so access logs
cannot leak which day a family recorded (security S3). Writes are
rate-limited per login (S2) and a no-op re-mark writes nothing.
"""

from datetime import date, timedelta
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel
from sqlalchemy import text

from app.core.flags import require_flag
from app.core.parents import MyChild, no_store
from app.core.tenancy import CurrentTenantDB
from app.modules.namaz import common
from app.modules.namaz.common import (
    BACKFILL_DAYS,
    FLAG,
    STREAK_LOOKBACK_DAYS,
    NamazClearIn,
    NamazDayIn,
    NamazDayOut,
)

router = APIRouter(
    tags=["parent: namaz"], dependencies=[Depends(require_flag(FLAG))], responses=common.RESP
)


class NamazLogOut(BaseModel):
    student_id: UUID
    period: Literal["week", "month"]
    start_date: date
    end_date: date
    today: date
    days: list[NamazDayOut]  # every day of the period; future days empty


class NamazSummaryOut(BaseModel):
    student_id: UUID
    today: date
    week_start: date
    week_end: date
    prayed_this_week: int
    qaza_this_week: int
    days_logged_this_week: int  # days with at least one live entry
    complete_days_this_week: int  # all five marked prayed or qaza
    current_streak_days: int  # gentle: unfinished today does not break it


def _check_loggable(day: date, today: date) -> None:
    if day > today:
        raise HTTPException(status_code=422, detail="cannot log a future date")
    if day < today - timedelta(days=BACKFILL_DAYS):
        raise HTTPException(
            status_code=422,
            detail=f"only today and the past {BACKFILL_DAYS} days can be logged",
        )


@router.get("/children/{student_id}/namaz", operation_id="getChildNamazLog")
async def get_child_namaz_log(
    student_id: MyChild,
    db: CurrentTenantDB,
    response: Response,
    period: Literal["week", "month"] = "week",
    anchor: date | None = None,
) -> NamazLogOut:
    """Week or month log for one linked child (404 for anyone else's).

    `anchor` picks the week/month (default: the current one); a future
    anchor is refused rather than showing an empty future calendar.
    """
    no_store(response)
    today = await common.school_today(db.session)
    anchor_day = anchor or today
    if anchor_day > today:
        raise HTTPException(status_code=422, detail="cannot view a future date")
    start, end = (
        common.week_range(anchor_day) if period == "week" else common.month_range(anchor_day)
    )
    rows = (
        await db.session.execute(
            text(
                "SELECT log_date, prayer, status FROM namaz_logs"
                " WHERE student_id = :s AND log_date BETWEEN :start AND :end"
                "   AND status IS NOT NULL"
            ),
            {"s": student_id, "start": start, "end": end},
        )
    ).all()
    by_day: dict[date, dict[str, str]] = {}
    for r in rows:
        by_day.setdefault(r.log_date, {})[r.prayer] = r.status
    days = []
    cursor = start
    while cursor <= end:
        days.append(common.day_out(cursor, by_day.get(cursor, {})))
        cursor += timedelta(days=1)
    return NamazLogOut(
        student_id=student_id,
        period=period,
        start_date=start,
        end_date=end,
        today=today,
        days=days,
    )


@router.get("/children/{student_id}/namaz/summary", operation_id="getChildNamazSummary")
async def get_child_namaz_summary(
    student_id: MyChild, db: CurrentTenantDB, response: Response
) -> NamazSummaryOut:
    """This week's gentle counts and the current streak for one child."""
    no_store(response)
    today = await common.school_today(db.session)
    week_start, week_end = common.week_range(today)
    rows = (
        await db.session.execute(
            text(
                "SELECT log_date, prayer, status FROM namaz_logs"
                " WHERE student_id = :s AND status IS NOT NULL"
                "   AND log_date BETWEEN :from_day AND :today"
            ),
            {
                "s": student_id,
                "from_day": today - timedelta(days=STREAK_LOOKBACK_DAYS),
                "today": today,
            },
        )
    ).all()
    triples = [(r.log_date, r.prayer, r.status) for r in rows]
    week_rows = [t for t in triples if week_start <= t[0] <= week_end]
    complete = common.complete_days(triples)
    return NamazSummaryOut(
        student_id=student_id,
        today=today,
        week_start=week_start,
        week_end=week_end,
        prayed_this_week=sum(1 for _, _, s in week_rows if s == "prayed"),
        qaza_this_week=sum(1 for _, _, s in week_rows if s == "qaza"),
        days_logged_this_week=len({d for d, _, _ in week_rows}),
        complete_days_this_week=sum(1 for d in complete if week_start <= d <= week_end),
        current_streak_days=common.compute_streak(complete, today),
    )


@router.put("/children/{student_id}/namaz", operation_id="putChildNamazDay")
async def put_child_namaz_day(
    student_id: MyChild,
    body: NamazDayIn,
    db: CurrentTenantDB,
    response: Response,
) -> NamazDayOut:
    """Upsert one day's entries (today and the past 7 days only).

    Prayers not named keep their stored entry; re-logging a cleared
    prayer revives its tombstone row.
    """
    no_store(response)
    common.check_rate_limit(db, common.WRITE_LIMITER, "too many changes; please wait a minute")
    log_date = body.log_date
    today = await common.school_today(db.session)
    _check_loggable(log_date, today)
    for entry in body.entries:
        await db.session.execute(
            text(
                "INSERT INTO namaz_logs"
                " (student_id, log_date, prayer, status, recorded_by, source)"
                " VALUES (:s, :d, :prayer, :status, :by, 'parent')"
                " ON CONFLICT (tenant_id, student_id, log_date, prayer) DO UPDATE"
                " SET status = excluded.status, recorded_by = excluded.recorded_by,"
                "     source = 'parent', cleared_at = NULL"
                # No-op re-mark (same live status): no UPDATE, no audit row.
                " WHERE namaz_logs.status IS DISTINCT FROM excluded.status"
            ),
            {
                "s": student_id,
                "d": log_date,
                "prayer": entry.prayer,
                "status": entry.status,
                "by": db.user_id,
            },
        )
    return await common.load_day(db.session, student_id, log_date)


@router.post("/children/{student_id}/namaz/clear", operation_id="clearChildNamazEntries")
async def clear_child_namaz_entries(
    student_id: MyChild,
    body: NamazClearIn,
    db: CurrentTenantDB,
    response: Response,
) -> NamazDayOut:
    """Clear entries (soft clear: status scrubbed to NULL, row kept).

    Idempotent, and allowed for any past day: a parent removing their
    child's sensitive data is never time-barred. Future dates 422.
    """
    no_store(response)
    common.check_rate_limit(db, common.WRITE_LIMITER, "too many changes; please wait a minute")
    log_date = body.log_date
    today = await common.school_today(db.session)
    if log_date > today:
        raise HTTPException(status_code=422, detail="cannot clear a future date")
    await db.session.execute(
        text(
            "UPDATE namaz_logs SET status = NULL, cleared_at = now(), recorded_by = :by"
            " WHERE student_id = :s AND log_date = :d AND prayer = ANY(:prayers)"
            "   AND status IS NOT NULL"
        ),
        {"s": student_id, "d": log_date, "prayers": list(body.prayers), "by": db.user_id},
    )
    return await common.load_day(db.session, student_id, log_date)
