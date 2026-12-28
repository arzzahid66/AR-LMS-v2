"""Class syllabus: topics per class + subject, coverage per section (Phase 2).

The topic list is the shared plan for a class + subject (branch comes via the
class); coverage is marked per section, because sections progress at
different speeds. The office (`syllabus.manage`, branch-scoped) writes
anywhere in scope. A teacher (`syllabus.write` without manage) writes topics
only for a class + subject they teach (a `teaching_assignments` row in any
section of the class, or class teacher of a section of it) and marks
coverage only in their own section + subject (or their own section as class
teacher). The subject must be taught in the class (`class_subjects`, else
422). Topics are deactivated, never deleted; progress counts active topics.

Gated by module `syllabus` (router mount) and feature flag `class_syllabus`
(here): both must be on for the school. Out-of-scope items answer 404.
"""

from datetime import date, datetime
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import AfterValidator, BaseModel, Field, StringConstraints, model_validator
from sqlalchemy import text

from app.core.flags import require_flag
from app.core.rbac import (
    DENIED,
    Access,
    branch_in_scope,
    guard,
    load_access,
    load_own_staff,
    not_found,
)
from app.core.schemas import ApiError
from app.core.tenancy import CurrentTenantDB

FLAG = "class_syllabus"
VIEW = "syllabus.view"
WRITE = "syllabus.write"
MANAGE = "syllabus.manage"


def _no_nul(value: str) -> str:
    if "\x00" in value:  # Postgres text cannot hold it
        raise ValueError("must not contain a NUL character")
    return value


Title = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=200),
    AfterValidator(_no_nul),
]
Chapter = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=200),
    AfterValidator(_no_nul),
]
Description = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=2000),
    AfterValidator(_no_nul),
]
Term = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=50),
    AfterValidator(_no_nul),
]
Note = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=1000),
    AfterValidator(_no_nul),
]
SortOrder = Annotated[int, Field(ge=0, le=100000)]


class TopicIn(BaseModel):
    class_id: UUID
    subject_id: UUID
    title: Title
    chapter: Chapter | None = None
    description: Description | None = None
    term: Term | None = None
    target_date: date | None = None
    sort_order: SortOrder | None = None  # None = append at the end


class TopicUpdate(BaseModel):
    """Full replace of the editable fields; class/subject never move."""

    title: Title
    chapter: Chapter | None = None
    description: Description | None = None
    term: Term | None = None
    target_date: date | None = None
    sort_order: SortOrder | None = None  # None = keep


class ReorderIn(BaseModel):
    class_id: UUID
    subject_id: UUID
    topic_ids: list[UUID] = Field(min_length=1, max_length=500)

    @model_validator(mode="after")
    def _unique(self) -> "ReorderIn":
        if len(set(self.topic_ids)) != len(self.topic_ids):
            raise ValueError("topic_ids must not repeat")
        return self


class MarkCoveredIn(BaseModel):
    section_id: UUID
    covered_on: date | None = None  # None = today in the school's timezone
    note: Note | None = None


class UnmarkCoveredIn(BaseModel):
    section_id: UUID


class TopicOut(BaseModel):
    id: UUID
    class_id: UUID
    class_name: str
    branch_id: UUID
    subject_id: UUID
    subject_name: str
    chapter: str | None
    title: str
    description: str | None
    term: str | None
    target_date: date | None
    sort_order: int
    is_active: bool
    # Coverage of the section asked about; all None when no section was given
    # (or the topic is not covered there yet).
    covered_on: date | None
    covered_by_name: str | None
    coverage_note: str | None
    created_at: datetime
    updated_at: datetime


class SectionProgress(BaseModel):
    section_id: UUID
    section_name: str
    covered_topics: int
    percent: float


class ProgressOut(BaseModel):
    class_id: UUID
    class_name: str
    subject_id: UUID
    subject_name: str
    total_topics: int  # active topics
    sections: list[SectionProgress]


_SELECT = (
    "SELECT t.id, t.class_id, c.name AS class_name, c.branch_id, t.subject_id,"
    " sub.name AS subject_name, t.chapter, t.title, t.description, t.term,"
    " t.target_date, t.sort_order, t.is_active, cov.covered_on,"
    " st.name AS covered_by_name, cov.note AS coverage_note,"
    " t.created_at, t.updated_at"
    " FROM syllabus_topics t"
    " JOIN classes c ON c.id = t.class_id"
    " JOIN subjects sub ON sub.id = t.subject_id"
    " LEFT JOIN syllabus_coverage cov"
    "   ON cov.topic_id = t.id AND cov.section_id = CAST(:section AS uuid)"
    " LEFT JOIN staff st ON st.id = cov.covered_by_staff_id"
)
_ORDER = " ORDER BY t.sort_order, t.created_at, t.id"

_RESP: dict[int | str, dict[str, object]] = {
    403: {"model": ApiError, "description": "Permission denied, or module/feature off"},
    404: {"model": ApiError, "description": "Not found (also outside your scope)"},
    422: {"model": ApiError, "description": "Subject not taught in this class, or bad input"},
}

router = APIRouter(tags=["syllabus"], responses=_RESP, dependencies=[Depends(require_flag(FLAG))])


async def require_syllabus_writer(db: CurrentTenantDB) -> Access:
    """Any-of guard for writes: syllabus.write (teacher) or syllabus.manage
    (office); which class/section each may touch is checked in the handler."""
    if db.user_id is None:  # unreachable: CurrentTenantDB always authenticates
        raise HTTPException(status_code=401, detail="not authenticated")
    access = await load_access(db.session, db.user_id)
    if not (access.has(WRITE) or access.has(MANAGE)):
        raise HTTPException(status_code=403, detail=DENIED)
    return access


require_syllabus_writer.permission = WRITE  # type: ignore[attr-defined]  # route-coverage test


async def school_today(db: CurrentTenantDB) -> date:
    """Today in the school's timezone (tenants.timezone), never the server's."""
    row = (
        await db.session.execute(
            text(
                "SELECT (now() AT TIME ZONE timezone)::date FROM tenants"
                " WHERE id = nullif(current_setting('app.tenant_id', true), '')::uuid"
            )
        )
    ).scalar_one()
    return row  # type: ignore[no-any-return]


def percent(covered: int, total: int) -> float:
    return round(covered * 100 / total, 1) if total else 0.0


async def _staff_id(db: CurrentTenantDB) -> UUID | None:
    if db.user_id is None:
        return None
    own = await load_own_staff(db.session, db.user_id)
    return own.staff_id if own is not None and own.active else None


async def _class_subject(db: CurrentTenantDB, class_id: UUID, subject_id: UUID) -> Any:
    """The class + subject pair, or 404 / 422 when the subject is not taught there."""
    row = (
        await db.session.execute(
            text(
                "SELECT c.branch_id, c.name AS class_name, sub.name AS subject_name,"
                " EXISTS (SELECT 1 FROM class_subjects cs"
                "         WHERE cs.class_id = c.id AND cs.subject_id = sub.id) AS taught"
                " FROM classes c, subjects sub WHERE c.id = :c AND sub.id = :s"
            ),
            {"c": class_id, "s": subject_id},
        )
    ).first()
    if row is None:
        # Say which one is missing only when the other exists is a leak-free
        # nicety the diary does not do either; one answer for both.
        raise not_found("class or subject")
    return row


def _require_taught(pair: Any) -> None:
    # After the scope check, so an out-of-scope caller learns nothing (404 first).
    if not pair.taught:
        raise HTTPException(status_code=422, detail="subject is not taught in this class")


async def _teaches_class_subject(
    db: CurrentTenantDB, staff_id: UUID | None, class_id: UUID, subject_id: UUID
) -> bool:
    """Subject teacher in any section of the class, or class teacher of one."""
    if staff_id is None:
        return False
    row = (
        await db.session.execute(
            text(
                "SELECT 1 FROM sections sec WHERE sec.class_id = :c AND ("
                "  sec.class_teacher_id = :staff OR EXISTS ("
                "    SELECT 1 FROM teaching_assignments ta"
                "    WHERE ta.section_id = sec.id AND ta.subject_id = :s"
                "      AND ta.staff_id = :staff)) LIMIT 1"
            ),
            {"c": class_id, "s": subject_id, "staff": staff_id},
        )
    ).first()
    return row is not None


async def _teaches_section_subject(
    db: CurrentTenantDB, staff_id: UUID | None, section_id: UUID, subject_id: UUID
) -> bool:
    if staff_id is None:
        return False
    row = (
        await db.session.execute(
            text(
                "SELECT 1 FROM sections sec WHERE sec.id = :sec AND ("
                "  sec.class_teacher_id = :staff OR EXISTS ("
                "    SELECT 1 FROM teaching_assignments ta"
                "    WHERE ta.section_id = sec.id AND ta.subject_id = :s"
                "      AND ta.staff_id = :staff)) LIMIT 1"
            ),
            {"sec": section_id, "s": subject_id, "staff": staff_id},
        )
    ).first()
    return row is not None


def _teacher_scoped(access: Access) -> bool:
    return access.has(WRITE) and not access.has(MANAGE)


async def _can_view(
    db: CurrentTenantDB, access: Access, branch_id: UUID, class_id: UUID, subject_id: UUID
) -> bool:
    if not branch_in_scope(access, VIEW, branch_id):
        return False
    if not _teacher_scoped(access):
        return True
    return await _teaches_class_subject(db, await _staff_id(db), class_id, subject_id)


async def _can_write_topics(
    db: CurrentTenantDB, access: Access, branch_id: UUID, class_id: UUID, subject_id: UUID
) -> bool:
    if branch_in_scope(access, MANAGE, branch_id):
        return True
    if not branch_in_scope(access, WRITE, branch_id):
        return False
    return await _teaches_class_subject(db, await _staff_id(db), class_id, subject_id)


async def _topic_row(db: CurrentTenantDB, topic_id: UUID, section_id: UUID | None) -> Any:
    return (
        await db.session.execute(
            text(_SELECT + " WHERE t.id = :id"), {"id": topic_id, "section": section_id}
        )
    ).first()


async def _topic_out(
    db: CurrentTenantDB, topic_id: UUID, section_id: UUID | None = None
) -> TopicOut:
    row = await _topic_row(db, topic_id, section_id)
    if row is None:  # unreachable after a write in this transaction
        raise not_found("syllabus topic")
    return TopicOut(**row._asdict())


async def _checked_section(
    db: CurrentTenantDB, access: Access, topic: Any, section_id: UUID
) -> None:
    """The section belongs to the topic's class and the caller may mark there."""
    section = (
        await db.session.execute(
            text("SELECT class_id FROM sections WHERE id = :id"), {"id": section_id}
        )
    ).first()
    if section is None or section.class_id != topic.class_id:
        raise not_found("section")
    if branch_in_scope(access, MANAGE, topic.branch_id):
        return
    if branch_in_scope(access, WRITE, topic.branch_id) and await _teaches_section_subject(
        db, await _staff_id(db), section_id, topic.subject_id
    ):
        return
    raise not_found("section")  # outside the caller's scope: no existence leak


@router.get("/topics", operation_id="syllabusListTopics")
async def list_topics(
    db: CurrentTenantDB,
    access: Annotated[Access, guard(VIEW)],
    class_id: UUID,
    subject_id: UUID,
    section_id: UUID | None = None,
    include_inactive: bool = False,
) -> list[TopicOut]:
    pair = await _class_subject(db, class_id, subject_id)
    if not await _can_view(db, access, pair.branch_id, class_id, subject_id):
        raise not_found("class")
    _require_taught(pair)
    if section_id is not None:
        section = (
            await db.session.execute(
                text("SELECT class_id FROM sections WHERE id = :id"), {"id": section_id}
            )
        ).first()
        if section is None or section.class_id != class_id:
            raise not_found("section")
        if _teacher_scoped(access) and not await _teaches_section_subject(
            db, await _staff_id(db), section_id, subject_id
        ):
            raise not_found("section")
    rows = (
        await db.session.execute(
            text(
                _SELECT + " WHERE t.class_id = :c AND t.subject_id = :s"
                " AND (:all OR t.is_active)" + _ORDER
            ),
            {"c": class_id, "s": subject_id, "section": section_id, "all": include_inactive},
        )
    ).all()
    return [TopicOut(**r._asdict()) for r in rows]


@router.post("/topics", operation_id="syllabusCreateTopic", status_code=201)
async def create_topic(
    body: TopicIn,
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_syllabus_writer)],
) -> TopicOut:
    pair = await _class_subject(db, body.class_id, body.subject_id)
    if not await _can_write_topics(db, access, pair.branch_id, body.class_id, body.subject_id):
        raise not_found("class")
    _require_taught(pair)
    sort_order = body.sort_order
    if sort_order is None:
        last = (
            await db.session.execute(
                text(
                    "SELECT coalesce(max(sort_order), -10) + 10 FROM syllabus_topics"
                    " WHERE class_id = :c AND subject_id = :s"
                ),
                {"c": body.class_id, "s": body.subject_id},
            )
        ).scalar_one()
        sort_order = int(last)
    topic_id = (
        await db.session.execute(
            text(
                "INSERT INTO syllabus_topics (class_id, subject_id, chapter, title,"
                " description, term, target_date, sort_order)"
                " VALUES (:c, :s, :chapter, :title, :description, :term, :target, :sort)"
                " RETURNING id"
            ),
            {
                "c": body.class_id,
                "s": body.subject_id,
                "chapter": body.chapter,
                "title": body.title,
                "description": body.description,
                "term": body.term,
                "target": body.target_date,
                "sort": sort_order,
            },
        )
    ).scalar_one()
    return await _topic_out(db, topic_id)


@router.post("/topics/reorder", operation_id="syllabusReorderTopics")
async def reorder_topics(
    body: ReorderIn,
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_syllabus_writer)],
) -> list[TopicOut]:
    pair = await _class_subject(db, body.class_id, body.subject_id)
    if not await _can_write_topics(db, access, pair.branch_id, body.class_id, body.subject_id):
        raise not_found("class")
    _require_taught(pair)
    existing = {
        r[0]
        for r in (
            await db.session.execute(
                text("SELECT id FROM syllabus_topics WHERE class_id = :c AND subject_id = :s"),
                {"c": body.class_id, "s": body.subject_id},
            )
        ).all()
    }
    if set(body.topic_ids) != existing:
        raise HTTPException(
            status_code=422,
            detail="topic_ids must list every topic of this class and subject exactly once",
        )
    for index, topic_id in enumerate(body.topic_ids):
        await db.session.execute(
            text("UPDATE syllabus_topics SET sort_order = :sort WHERE id = :id"),
            {"sort": (index + 1) * 10, "id": topic_id},
        )
    rows = (
        await db.session.execute(
            text(_SELECT + " WHERE t.class_id = :c AND t.subject_id = :s" + _ORDER),
            {"c": body.class_id, "s": body.subject_id, "section": None},
        )
    ).all()
    return [TopicOut(**r._asdict()) for r in rows]


async def _writable_topic(db: CurrentTenantDB, access: Access, topic_id: UUID) -> Any:
    row = await _topic_row(db, topic_id, None)
    if row is None or not await _can_write_topics(
        db, access, row.branch_id, row.class_id, row.subject_id
    ):
        raise not_found("syllabus topic")
    return row


@router.patch("/topics/{topic_id}", operation_id="syllabusUpdateTopic")
async def update_topic(
    topic_id: UUID,
    body: TopicUpdate,
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_syllabus_writer)],
) -> TopicOut:
    await _writable_topic(db, access, topic_id)
    await db.session.execute(
        text(
            "UPDATE syllabus_topics SET chapter = :chapter, title = :title,"
            " description = :description, term = :term, target_date = :target,"
            " sort_order = coalesce(CAST(:sort AS int), sort_order) WHERE id = :id"
        ),
        {
            "id": topic_id,
            "chapter": body.chapter,
            "title": body.title,
            "description": body.description,
            "term": body.term,
            "target": body.target_date,
            "sort": body.sort_order,
        },
    )
    return await _topic_out(db, topic_id)


@router.post("/topics/{topic_id}/active", operation_id="syllabusSetTopicActive")
async def set_topic_active(
    topic_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_syllabus_writer)],
    active: bool = True,
) -> TopicOut:
    await _writable_topic(db, access, topic_id)
    await db.session.execute(
        text("UPDATE syllabus_topics SET is_active = :a WHERE id = :id"),
        {"id": topic_id, "a": active},
    )
    return await _topic_out(db, topic_id)


@router.post("/topics/{topic_id}/mark-covered", operation_id="syllabusMarkCovered")
async def mark_covered(
    topic_id: UUID,
    body: MarkCoveredIn,
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_syllabus_writer)],
) -> TopicOut:
    topic = await _topic_row(db, topic_id, None)
    if topic is None:
        raise not_found("syllabus topic")
    await _checked_section(db, access, topic, body.section_id)
    if not topic.is_active:
        raise HTTPException(status_code=422, detail="topic is switched off")
    covered_on = body.covered_on or await school_today(db)
    if covered_on > await school_today(db):
        raise HTTPException(status_code=422, detail="covered_on must not be in the future")
    await db.session.execute(
        text(
            "INSERT INTO syllabus_coverage"
            " (topic_id, section_id, covered_on, covered_by_staff_id, note)"
            " VALUES (:t, :sec, :on, :by, :note)"
            " ON CONFLICT (tenant_id, topic_id, section_id) DO UPDATE SET"
            "   covered_on = EXCLUDED.covered_on,"
            "   covered_by_staff_id = EXCLUDED.covered_by_staff_id,"
            "   note = EXCLUDED.note"
        ),
        {
            "t": topic_id,
            "sec": body.section_id,
            "on": covered_on,
            "by": await _staff_id(db),
            "note": body.note,
        },
    )
    return await _topic_out(db, topic_id, body.section_id)


@router.post("/topics/{topic_id}/unmark-covered", operation_id="syllabusUnmarkCovered")
async def unmark_covered(
    topic_id: UUID,
    body: UnmarkCoveredIn,
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_syllabus_writer)],
) -> TopicOut:
    topic = await _topic_row(db, topic_id, None)
    if topic is None:
        raise not_found("syllabus topic")
    await _checked_section(db, access, topic, body.section_id)
    await db.session.execute(
        text("DELETE FROM syllabus_coverage WHERE topic_id = :t AND section_id = :sec"),
        {"t": topic_id, "sec": body.section_id},
    )
    return await _topic_out(db, topic_id, body.section_id)


@router.get("/progress", operation_id="syllabusProgress")
async def progress(
    db: CurrentTenantDB,
    access: Annotated[Access, guard(VIEW)],
    class_id: UUID,
    subject_id: UUID,
    section_id: UUID | None = None,
) -> ProgressOut:
    pair = await _class_subject(db, class_id, subject_id)
    if not await _can_view(db, access, pair.branch_id, class_id, subject_id):
        raise not_found("class")
    _require_taught(pair)
    staff_id = await _staff_id(db) if _teacher_scoped(access) else None
    rows = (
        await db.session.execute(
            text(
                "SELECT sec.id AS section_id, sec.name AS section_name,"
                " (SELECT count(*) FROM syllabus_topics t"
                "   WHERE t.class_id = :c AND t.subject_id = :s AND t.is_active)"
                "   AS total_topics,"
                " count(cov.id) AS covered_topics"
                " FROM sections sec"
                " LEFT JOIN syllabus_coverage cov ON cov.section_id = sec.id"
                "   AND cov.topic_id IN (SELECT id FROM syllabus_topics"
                "     WHERE class_id = :c AND subject_id = :s AND is_active)"
                " WHERE sec.class_id = :c"
                "   AND (CAST(:section AS uuid) IS NULL OR sec.id = :section)"
                "   AND (NOT :teacher_scoped OR sec.class_teacher_id = :staff OR EXISTS ("
                "     SELECT 1 FROM teaching_assignments ta"
                "     WHERE ta.section_id = sec.id AND ta.subject_id = :s"
                "       AND ta.staff_id = :staff))"
                " GROUP BY sec.id, sec.name ORDER BY sec.name, sec.id"
            ),
            {
                "c": class_id,
                "s": subject_id,
                "section": section_id,
                "teacher_scoped": _teacher_scoped(access),
                "staff": staff_id,
            },
        )
    ).all()
    if section_id is not None and not rows:
        raise not_found("section")
    total = int(rows[0].total_topics) if rows else 0
    if not rows:  # a class with no sections yet: still report the topic total
        total = int(
            (
                await db.session.execute(
                    text(
                        "SELECT count(*) FROM syllabus_topics"
                        " WHERE class_id = :c AND subject_id = :s AND is_active"
                    ),
                    {"c": class_id, "s": subject_id},
                )
            ).scalar_one()
        )
    return ProgressOut(
        class_id=class_id,
        class_name=pair.class_name,
        subject_id=subject_id,
        subject_name=pair.subject_name,
        total_topics=total,
        sections=[
            SectionProgress(
                section_id=r.section_id,
                section_name=r.section_name,
                covered_topics=int(r.covered_topics),
                percent=percent(int(r.covered_topics), total),
            )
            for r in rows
        ],
    )
