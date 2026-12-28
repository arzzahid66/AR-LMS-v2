"""Shared pieces of the question bank + paper maker (Phase 3).

Gated by module `questionbank` (router mount) and feature flag
`question_bank` (here): both must be on for the school, pilot-first.
Permissions: questionbank.view (read approved questions and final
papers in branch scope), questionbank.manage (the teacher's pen:
author questions, compose papers; without approve, only for a
class + subject they teach), questionbank.approve (decide pending
questions, never their own). Correct answers are staff-only: there
is no parent/student route in this module, and the print view of a
paper never carries them. The answer key needs manage or approve:
a draft's key is the author's or an approver's in branch scope, a
final paper's key is manage/approve in branch scope; view-only
never reaches a key (security S1).
"""

import hashlib
import re
import unicodedata
from datetime import datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import HTTPException
from pydantic import AfterValidator, BaseModel, Field, StringConstraints, model_validator
from sqlalchemy import text

from app.core.ratelimit import FixedWindowLimiter
from app.core.rbac import DENIED, Access, branch_in_scope, load_access, load_own_staff, not_found
from app.core.tenancy import CurrentTenantDB

FLAG = "question_bank"
VIEW = "questionbank.view"
MANAGE = "questionbank.manage"
APPROVE = "questionbank.approve"

# Per (tenant, user), in-process like chat's limiter: question/paper
# writes each write audit rows, so one login must not flood them.
WRITE_LIMITER = FixedWindowLimiter(limit=60, window_seconds=60)


def check_write_limit(db: CurrentTenantDB, weight: int = 1) -> None:
    key = f"qb-write:{db.tenant_id}:{db.user_id}"
    if not WRITE_LIMITER.allow(key, weight):
        raise HTTPException(
            status_code=429,
            detail="too many changes; please wait a minute",
            headers={"Retry-After": str(WRITE_LIMITER.retry_after(key, weight))},
        )


def composition_weight(sections: int, questions: int) -> int:
    """Write-limiter cost of one composition PUT (security S3).

    Replacing a composition deletes + inserts every section/item row
    (each an audit row), so a flat cost of 1 let one login write
    ~62k audit rows a minute. One credit per 10 rows in the new
    composition bounds that to roughly a thousand audit rows a
    minute, while the largest paper the API accepts (20 sections +
    500 questions = 53 credits) still fits a fresh window.
    """
    return 1 + (sections + questions) // 10


def _no_nul(value: str) -> str:
    if "\x00" in value:  # Postgres text cannot hold it
        raise ValueError("must not contain a NUL character")
    return value


Topic = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=200),
    AfterValidator(_no_nul),
]
QuestionText = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=5000),
    AfterValidator(_no_nul),
]
OptionText = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=1000),
    AfterValidator(_no_nul),
]
AnswerText = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=5000),
    AfterValidator(_no_nul),
]
Title = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=200),
    AfterValidator(_no_nul),
]
Label = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=100),
    AfterValidator(_no_nul),
]
Instructions = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=2000),
    AfterValidator(_no_nul),
]
Note = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=1000),
    AfterValidator(_no_nul),
]
Marks = Annotated[int, Field(ge=1, le=100)]

QType = Literal["mcq", "short", "long", "true_false"]
Difficulty = Literal["easy", "medium", "hard"]
QStatus = Literal["draft", "pending", "approved", "rejected"]


def normalize_text(value: str | None) -> str:
    """Normal form for the duplicate guard: case, spacing and
    punctuation differences do not make a new question."""
    if not value:
        return ""
    folded = unicodedata.normalize("NFKC", value).casefold()
    return re.sub(r"[^\w]+", " ", folded, flags=re.UNICODE).strip()


def dup_hash(text_en: str | None, text_ur: str | None) -> str:
    joined = f"{normalize_text(text_en)}\n{normalize_text(text_ur)}"
    return hashlib.sha256(joined.encode("utf-8")).hexdigest()


class OptionIn(BaseModel):
    key: Annotated[str, StringConstraints(pattern=r"^[A-H]$")]
    text_en: OptionText | None = None
    text_ur: OptionText | None = None

    @model_validator(mode="after")
    def _has_text(self) -> "OptionIn":
        if not self.text_en and not self.text_ur:
            raise ValueError("each option needs English or Urdu text")
        return self


class OptionOut(BaseModel):
    key: str
    text_en: str | None
    text_ur: str | None


class QuestionFields(BaseModel):
    """The editable fields of a question (class/subject never move)."""

    topic: Topic
    qtype: QType
    difficulty: Difficulty
    marks: Marks
    text_en: QuestionText | None = None
    text_ur: QuestionText | None = None
    options: list[OptionIn] = Field(default_factory=list, max_length=8)
    correct_option: str | None = None  # 'A'..'H' (mcq) or 'true'/'false'
    model_answer_en: AnswerText | None = None  # short/long marking guide
    model_answer_ur: AnswerText | None = None

    @model_validator(mode="after")
    def _shape(self) -> "QuestionFields":
        if not self.text_en and not self.text_ur:
            raise ValueError("question needs English or Urdu text")
        if not normalize_text(self.text_en) and not normalize_text(self.text_ur):
            raise ValueError("question text must contain words or numbers")
        if self.qtype == "mcq":
            if not 2 <= len(self.options) <= 8:
                raise ValueError("an MCQ needs 2 to 8 options")
            keys = [o.key for o in self.options]
            if len(set(keys)) != len(keys):
                raise ValueError("option keys must not repeat")
            if self.correct_option not in keys:
                raise ValueError("correct_option must be one of the option keys")
            seen = {
                f"{normalize_text(o.text_en)}\n{normalize_text(o.text_ur)}" for o in self.options
            }
            if len(seen) != len(self.options):
                raise ValueError("options must not repeat the same text")
            if self.model_answer_en or self.model_answer_ur:
                raise ValueError("an MCQ has a correct option, not a model answer")
        elif self.qtype == "true_false":
            if self.options:
                raise ValueError("a true/false question has no options list")
            if self.correct_option not in ("true", "false"):
                raise ValueError("correct_option must be 'true' or 'false'")
            if self.model_answer_en or self.model_answer_ur:
                raise ValueError("a true/false question has no model answer")
        else:  # short / long
            if self.options:
                raise ValueError("a short/long question has no options list")
            if self.correct_option is not None:
                raise ValueError("a short/long question has no correct option")
            if not self.model_answer_en and not self.model_answer_ur:
                raise ValueError("a short/long question needs a model answer")
        return self


class QuestionIn(QuestionFields):
    class_id: UUID
    subject_id: UUID


class QuestionOut(BaseModel):
    id: UUID
    class_id: UUID
    class_name: str
    branch_id: UUID
    subject_id: UUID
    subject_name: str
    topic: str
    qtype: QType
    difficulty: Difficulty
    marks: int
    text_en: str | None
    text_ur: str | None
    options: list[OptionOut]
    # Staff-only answer key; this schema is never served to a
    # parent/student (no such route exists in this module).
    correct_option: str | None
    model_answer_en: str | None
    model_answer_ur: str | None
    status: QStatus
    author_id: UUID
    author_name: str | None
    submitted_at: datetime | None
    reviewed_by: UUID | None
    reviewed_at: datetime | None
    review_note: str | None
    created_at: datetime
    updated_at: datetime


async def require_qb_reader(db: CurrentTenantDB) -> Access:
    """Any-of guard for reads: view, manage or approve (an approve-only
    role must still reach the pending queue). Which rows each may see
    is checked in the handler."""
    if db.user_id is None:  # unreachable: CurrentTenantDB always authenticates
        raise HTTPException(status_code=401, detail="not authenticated")
    access = await load_access(db.session, db.user_id)
    if not (access.has(VIEW) or access.has(MANAGE) or access.has(APPROVE)):
        raise HTTPException(status_code=403, detail=DENIED)
    return access


require_qb_reader.permission = VIEW  # type: ignore[attr-defined]  # route-coverage test


async def require_qb_key_reader(db: CurrentTenantDB) -> Access:
    """Answer-key guard: manage OR approve (an approve-only role may
    read a key; a view-only login never may). Which papers each may
    read a key for — draft vs final, branch scope — is the handler's
    check (security S1)."""
    if db.user_id is None:  # unreachable: CurrentTenantDB always authenticates
        raise HTTPException(status_code=401, detail="not authenticated")
    access = await load_access(db.session, db.user_id)
    if not (access.has(MANAGE) or access.has(APPROVE)):
        raise HTTPException(status_code=403, detail=DENIED)
    return access


require_qb_key_reader.permission = MANAGE  # type: ignore[attr-defined]  # route-coverage test


async def class_subject(db: CurrentTenantDB, class_id: UUID, subject_id: UUID) -> Any:
    """The class + subject pair (branch via the class), or 404."""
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
        raise not_found("class or subject")
    return row


def require_taught(pair: Any) -> None:
    # After the scope check, so an out-of-scope caller learns nothing (404 first).
    if not pair.taught:
        raise HTTPException(status_code=422, detail="subject is not taught in this class")


async def _staff_id(db: CurrentTenantDB) -> UUID | None:
    if db.user_id is None:
        return None
    own = await load_own_staff(db.session, db.user_id)
    return own.staff_id if own is not None and own.active else None


async def teaches_class_subject(db: CurrentTenantDB, class_id: UUID, subject_id: UUID) -> bool:
    """Subject teacher in any section of the class, or class teacher of one."""
    staff_id = await _staff_id(db)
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


async def can_author(
    db: CurrentTenantDB, access: Access, branch_id: UUID, class_id: UUID, subject_id: UUID
) -> bool:
    """May this login write questions/papers for the class + subject?
    Branch-scoped manage, and (without approve in that branch) only a
    class + subject they teach — the syllabus teacher-pen pattern."""
    if not branch_in_scope(access, MANAGE, branch_id):
        return False
    if branch_in_scope(access, APPROVE, branch_id):
        return True
    return await teaches_class_subject(db, class_id, subject_id)


def question_visible(access: Access, user_id: UUID | None, row: Any) -> bool:
    """Approved: view in branch scope. Pending: author or approver in
    branch scope. Draft/rejected: the author only."""
    if row.author_id == user_id:
        return True
    if row.status == "approved":
        return branch_in_scope(access, VIEW, row.branch_id) or branch_in_scope(
            access, MANAGE, row.branch_id
        )
    if row.status == "pending":
        return branch_in_scope(access, APPROVE, row.branch_id)
    return False


def paper_visible(access: Access, user_id: UUID | None, row: Any) -> bool:
    """Final: view/manage in branch scope. Draft: author, or an
    approver in branch scope (office oversight)."""
    if row.author_id == user_id:
        return True
    if row.status == "final":
        return branch_in_scope(access, VIEW, row.branch_id) or branch_in_scope(
            access, MANAGE, row.branch_id
        )
    return branch_in_scope(access, APPROVE, row.branch_id)
