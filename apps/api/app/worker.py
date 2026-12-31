"""Background worker: `arq app.worker.WorkerSettings` (its own process, never part of the API).

Every 30 seconds it sends the attendance alerts that are due (Web Push; needs VAPID_PRIVATE_KEY
and VAPID_SUBJECT, which only this process has), and the chat pushes, live-class reminders
admission-inquiry office pushes, announcement pushes, diary pushes,
exam-result pushes, leave pushes and fee-challan pushes on their own offsets. Two nightly jobs: the
fee integrity check, and a cleanup (student uploads nobody imported within
7 days, alert/reminder rows older than 90 days).
It connects as fss_app only (DATABASE_URL) and needs no JWT
secret. Arq does not catch up a run missed while the worker was down; the school then shows when
it was last checked.
"""

import json
from typing import Any
from zoneinfo import ZoneInfo

from arq import cron
from arq.connections import RedisSettings
from pydantic import Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict

from app.core.db import create_engine
from app.core.monitoring import init_monitoring
from app.modules.announcements.notifications import deliver_all as deliver_announcement_pushes
from app.modules.announcements.notifications import purge_old as purge_announcement_pushes
from app.modules.attendance.alerts import deliver_all, purge_old
from app.modules.attendance.notifications import deliver_all as deliver_leave_pushes
from app.modules.attendance.notifications import purge_old as purge_leave_pushes
from app.modules.chat.notifications import deliver_all as deliver_chat
from app.modules.diary.notifications import deliver_all as deliver_diary_pushes
from app.modules.diary.notifications import purge_old as purge_diary_pushes
from app.modules.exams.notifications import deliver_all as deliver_exam_result_pushes
from app.modules.exams.notifications import purge_old as purge_exam_result_pushes
from app.modules.fees.integrity import check_all
from app.modules.fees.notifications import deliver_all as deliver_fee_challan_pushes
from app.modules.fees.notifications import purge_old as purge_fee_challan_pushes
from app.modules.lms.reminders import deliver_all as deliver_live_reminders
from app.modules.lms.reminders import purge_old as purge_live_reminders
from app.modules.students.imports import purge_expired
from app.modules.website.notifications import deliver_all as deliver_inquiry_pushes
from app.modules.website.notifications import purge_old as purge_inquiry_pushes


class JobSettings(BaseSettings):
    model_config = SettingsConfigDict(extra="ignore", hide_input_in_errors=True)

    database_url: SecretStr
    redis_url: SecretStr = SecretStr("redis://localhost:6379/0")
    fee_check_hour: int = Field(default=2, ge=0, le=23)  # o'clock, Asia/Karachi


settings = JobSettings()

# Env-gated: no-op unless SENTRY_DSN is set (runbook §4).
init_monitoring("worker")


def pack_job(data: dict[str, Any]) -> bytes:
    """JSON, never Arq's default pickle: whoever can write to Redis must not be able to run code
    here. default=str: a failed job's result is an exception."""
    return json.dumps(data, default=str).encode()


async def startup(ctx: dict[Any, Any]) -> None:
    ctx["engine"] = create_engine(settings.database_url.get_secret_value())


async def shutdown(ctx: dict[Any, Any]) -> None:
    await ctx["engine"].dispose()


async def fee_integrity_check(ctx: dict[Any, Any]) -> dict[str, int]:
    outcomes = await check_all(ctx["engine"])
    result: dict[str, int] = {}
    for outcome in outcomes:
        result[outcome.status] = result.get(outcome.status, 0) + 1
    return result  # arq logs it: schools per status


async def student_import_cleanup(ctx: dict[Any, Any]) -> dict[str, int]:
    """The nightly cleanup."""
    return {
        "imports": await purge_expired(ctx["engine"]),
        "alerts": await purge_old(ctx["engine"]),
        "live_reminders": await purge_live_reminders(ctx["engine"]),
        "inquiry_pushes": await purge_inquiry_pushes(ctx["engine"]),
        "announcement_pushes": await purge_announcement_pushes(ctx["engine"]),
        "diary_pushes": await purge_diary_pushes(ctx["engine"]),
        "exam_result_pushes": await purge_exam_result_pushes(ctx["engine"]),
        "leave_pushes": await purge_leave_pushes(ctx["engine"]),
        "fee_challan_pushes": await purge_fee_challan_pushes(ctx["engine"]),
    }


async def attendance_alerts(ctx: dict[Any, Any]) -> dict[str, int]:
    return await deliver_all(ctx["engine"])


async def chat_notifications(ctx: dict[Any, Any]) -> dict[str, int]:
    return await deliver_chat(ctx["engine"])


async def live_class_reminders(ctx: dict[Any, Any]) -> dict[str, int]:
    return await deliver_live_reminders(ctx["engine"])


async def admission_inquiry_pushes(ctx: dict[Any, Any]) -> dict[str, int]:
    return await deliver_inquiry_pushes(ctx["engine"])


async def announcement_pushes(ctx: dict[Any, Any]) -> dict[str, int]:
    return await deliver_announcement_pushes(ctx["engine"])


async def diary_pushes(ctx: dict[Any, Any]) -> dict[str, int]:
    return await deliver_diary_pushes(ctx["engine"])


async def exam_result_pushes(ctx: dict[Any, Any]) -> dict[str, int]:
    return await deliver_exam_result_pushes(ctx["engine"])


async def leave_pushes(ctx: dict[Any, Any]) -> dict[str, int]:
    return await deliver_leave_pushes(ctx["engine"])


async def fee_challan_pushes(ctx: dict[Any, Any]) -> dict[str, int]:
    return await deliver_fee_challan_pushes(ctx["engine"])


class WorkerSettings:
    # cron jobs are unique per scheduled time, so two workers do not both run it
    cron_jobs = [
        cron(attendance_alerts, second={0, 30}, timeout=600, max_tries=1),
        cron(chat_notifications, second={15, 45}, timeout=600, max_tries=1),
        cron(live_class_reminders, second={7, 37}, timeout=600, max_tries=1),
        cron(admission_inquiry_pushes, second={22, 52}, timeout=600, max_tries=1),
        cron(announcement_pushes, second={12, 42}, timeout=600, max_tries=1),
        cron(diary_pushes, second={17, 47}, timeout=600, max_tries=1),
        cron(exam_result_pushes, second={27, 57}, timeout=600, max_tries=1),
        cron(leave_pushes, second={2, 32}, timeout=600, max_tries=1),
        cron(fee_challan_pushes, second={20, 50}, timeout=600, max_tries=1),
        cron(fee_integrity_check, hour=settings.fee_check_hour, minute=0, timeout=3600),
        cron(student_import_cleanup, hour=settings.fee_check_hour, minute=30, timeout=600),
    ]
    timezone = ZoneInfo("Asia/Karachi")
    redis_settings = RedisSettings.from_dsn(settings.redis_url.get_secret_value())
    job_serializer = pack_job
    job_deserializer = json.loads
    on_startup = startup
    on_shutdown = shutdown
    health_check_interval = 60  # for `arq --check`
