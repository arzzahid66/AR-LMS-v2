"""A parent's class syllabus: topics + covered status for a linked child.

Mounted by app.main at /api/v1/parent behind module `syllabus` and flag
`parent_portal`; the `class_syllabus` flag is required here too. What a
parent may read is decided by their guardian links (MyChild) plus the
child's current-session enrollment: that class's subjects and active topics,
with coverage of the child's own section only, read on every request.
"""

from datetime import date
from uuid import UUID

from fastapi import APIRouter, Depends, Response
from pydantic import BaseModel
from sqlalchemy import text

from app.core.flags import require_flag
from app.core.parents import MyChild, no_store
from app.core.tenancy import CurrentTenantDB
from app.modules.syllabus.office import FLAG, percent

router = APIRouter(tags=["parent: syllabus"], dependencies=[Depends(require_flag(FLAG))])


class ParentTopic(BaseModel):
    id: UUID
    chapter: str | None
    title: str
    description: str | None
    term: str | None
    target_date: date | None
    sort_order: int
    covered_on: date | None
    covered_by_name: str | None
    coverage_note: str | None


class ParentSubjectSyllabus(BaseModel):
    subject_id: UUID
    subject_name: str
    total_topics: int
    covered_topics: int
    percent: float
    topics: list[ParentTopic]


class ParentSyllabusOut(BaseModel):
    student_id: UUID
    class_id: UUID | None
    class_name: str | None
    section_id: UUID | None
    section_name: str | None
    subjects: list[ParentSubjectSyllabus]


@router.get("/children/{student_id}/syllabus", operation_id="getChildSyllabus")
async def get_child_syllabus(
    student_id: MyChild,
    db: CurrentTenantDB,
    response: Response,
    subject_id: UUID | None = None,
) -> ParentSyllabusOut:
    """Syllabus for one linked child's class/section (404 for anyone else's)."""
    no_store(response)
    place = (
        await db.session.execute(
            text(
                "SELECT sec.id AS section_id, sec.name AS section_name,"
                " c.id AS class_id, c.name AS class_name"
                " FROM enrollments e"
                " JOIN academic_sessions ses ON ses.id = e.session_id AND ses.is_current"
                " JOIN students s ON s.id = e.student_id AND s.status = 'active'"
                " JOIN sections sec ON sec.id = e.section_id"
                " JOIN classes c ON c.id = sec.class_id"
                " WHERE e.student_id = :child AND e.status = 'enrolled'"
            ),
            {"child": student_id},
        )
    ).first()
    if place is None:  # inactive or unenrolled: nothing to show, not an error
        return ParentSyllabusOut(
            student_id=student_id,
            class_id=None,
            class_name=None,
            section_id=None,
            section_name=None,
            subjects=[],
        )
    rows = (
        await db.session.execute(
            text(
                "SELECT sub.id AS subject_id, sub.name AS subject_name, t.id, t.chapter,"
                " t.title, t.description, t.term, t.target_date, t.sort_order,"
                " cov.covered_on, st.name AS covered_by_name, cov.note AS coverage_note"
                " FROM class_subjects cs"
                " JOIN subjects sub ON sub.id = cs.subject_id"
                " LEFT JOIN syllabus_topics t"
                "   ON t.class_id = cs.class_id AND t.subject_id = cs.subject_id"
                "   AND t.is_active"
                " LEFT JOIN syllabus_coverage cov"
                "   ON cov.topic_id = t.id AND cov.section_id = :section"
                " LEFT JOIN staff st ON st.id = cov.covered_by_staff_id"
                " WHERE cs.class_id = :class"
                "   AND (CAST(:subject AS uuid) IS NULL OR cs.subject_id = :subject)"
                " ORDER BY sub.name, t.sort_order, t.created_at, t.id"
            ),
            {"class": place.class_id, "section": place.section_id, "subject": subject_id},
        )
    ).all()
    subjects: dict[UUID, ParentSubjectSyllabus] = {}
    for r in rows:
        entry = subjects.setdefault(
            r.subject_id,
            ParentSubjectSyllabus(
                subject_id=r.subject_id,
                subject_name=r.subject_name,
                total_topics=0,
                covered_topics=0,
                percent=0.0,
                topics=[],
            ),
        )
        if r.id is None:  # subject taught, no topics yet
            continue
        entry.topics.append(
            ParentTopic(
                id=r.id,
                chapter=r.chapter,
                title=r.title,
                description=r.description,
                term=r.term,
                target_date=r.target_date,
                sort_order=r.sort_order,
                covered_on=r.covered_on,
                covered_by_name=r.covered_by_name,
                coverage_note=r.coverage_note,
            )
        )
        entry.total_topics += 1
        if r.covered_on is not None:
            entry.covered_topics += 1
    for entry in subjects.values():
        entry.percent = percent(entry.covered_topics, entry.total_topics)
    return ParentSyllabusOut(
        student_id=student_id,
        class_id=place.class_id,
        class_name=place.class_name,
        section_id=place.section_id,
        section_name=place.section_name,
        subjects=list(subjects.values()),
    )
