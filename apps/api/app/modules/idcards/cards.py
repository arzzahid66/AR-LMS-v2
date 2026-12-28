"""ID card office: list, issue (single + bulk), regenerate, revoke, print data.

`idcards.manage` (branch-scoped) issues and revokes; `idcards.view` lists.
The token and manual code are returned once, by issue/regenerate (bulk
included, ready to print); only their hashes are stored, so print-data can
never re-show a token — a reprint is a regenerate, which kills the old card.
"""

from datetime import date
from typing import Annotated, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from app.core.rbac import Access, branch_in_scope, guard, not_found
from app.core.tenancy import CurrentTenantDB
from app.modules.idcards.common import (
    CARD_COUNT,
    CARD_SELECT,
    ERRORS,
    MANAGE,
    VIEW,
    CardOut,
    CardPage,
    IssuedCard,
    Page,
    PageSize,
    PersonType,
    PrintData,
    card_by_id,
    card_out,
    format_manual_code,
    manual_code_hash,
    new_manual_code,
    new_token,
    person,
    scope_ids,
    sha256_hex,
)

router = APIRouter(tags=["idcards"], responses=ERRORS)

BULK_CAP = 1000


class IssueIn(BaseModel):
    person_type: PersonType
    person_id: UUID
    expires_on: date | None = None


class BulkIn(BaseModel):
    person_type: PersonType
    # students: one section, or one class (all its sections); staff: one branch
    section_id: UUID | None = None
    class_id: UUID | None = None
    branch_id: UUID | None = None
    expires_on: date | None = None


class BulkOut(BaseModel):
    issued: list[IssuedCard]  # print-ready, tokens shown this once
    skipped: int  # already had an active card (or inactive)


class PrintIn(BaseModel):
    card_ids: list[UUID] = Field(min_length=1, max_length=BULK_CAP)


async def _issue(
    db: CurrentTenantDB,
    person_type: PersonType,
    person_id: UUID,
    branch_id: UUID,
    expires_on: date | None,
) -> IssuedCard:
    card_id = uuid4()
    token, code = new_token(card_id), new_manual_code()
    await db.session.execute(
        text(
            "INSERT INTO id_cards (id, person_type, student_id, staff_id, branch_id,"
            " token_hash, manual_code_hash, expires_on)"
            " VALUES (:id, :pt, :sid, :fid, :b, :th, :ch, :exp)"
        ),
        {
            "id": card_id,
            "pt": person_type,
            "sid": person_id if person_type == "student" else None,
            "fid": person_id if person_type == "staff" else None,
            "b": branch_id,
            "th": sha256_hex(token),
            "ch": manual_code_hash(code),
            "exp": expires_on,
        },
    )
    card = await card_by_id(db.session, card_id)
    if card is None:  # just inserted in this transaction
        raise RuntimeError("issued card vanished")
    return IssuedCard(**card.model_dump(), token=token, manual_code=format_manual_code(code))


async def _manageable_card(db: CurrentTenantDB, access: Access, card_id: UUID) -> CardOut:
    card = await card_by_id(db.session, card_id)
    if card is None or not branch_in_scope(access, MANAGE, card.branch_id):
        raise not_found("card")
    return card


def _list_sql(where: str) -> tuple[str, str]:
    """(list, count) SQL for one constant WHERE clause; values stay bound."""
    return (
        CARD_SELECT + where + " ORDER BY c.person_type, person_name, c.id LIMIT :lim OFFSET :off",
        CARD_COUNT + where,
    )


@router.get("/cards", operation_id="idcardsListCards")
async def list_cards(
    db: CurrentTenantDB,
    access: Annotated[Access, guard(VIEW)],
    person_type: PersonType | None = None,
    status: Literal["active", "revoked"] | None = None,
    branch_id: UUID | None = None,
    section_id: UUID | None = None,
    search: Annotated[str | None, Query(max_length=100)] = None,
    page: Page = 1,
    page_size: PageSize = 50,
) -> CardPage:
    where = (
        " WHERE (CAST(:scope AS uuid[]) IS NULL OR c.branch_id = ANY(:scope))"
        " AND (CAST(:pt AS text) IS NULL OR c.person_type = :pt)"
        " AND (CAST(:st AS text) IS NULL OR c.status = :st)"
        " AND (CAST(:bid AS uuid) IS NULL OR c.branch_id = :bid)"
        " AND (CAST(:sec AS uuid) IS NULL OR e.section_id = :sec)"
        " AND (CAST(:q AS text) IS NULL OR coalesce(st.admission_no, sf.employee_no)"
        "        ILIKE '%' || :q || '%'"
        "      OR coalesce(trim(st.first_name || ' ' || coalesce(st.last_name, '')), sf.name)"
        "        ILIKE '%' || :q || '%')"
    )
    params = {
        "scope": scope_ids(access, VIEW),
        "pt": person_type,
        "st": status,
        "bid": branch_id,
        "sec": section_id,
        "q": search.strip() if search else None,
    }
    sql = _list_sql(where)
    total = (await db.session.execute(text(sql[1]), params)).scalar_one()
    rows = await db.session.execute(
        text(sql[0]), {**params, "lim": page_size, "off": (page - 1) * page_size}
    )
    return CardPage(items=[card_out(r) for r in rows], total=total, page=page, page_size=page_size)


@router.post("/cards", status_code=201, operation_id="idcardsIssueCard")
async def issue_card(
    body: IssueIn, db: CurrentTenantDB, access: Annotated[Access, guard(MANAGE)]
) -> IssuedCard:
    found = await person(db.session, body.person_type, body.person_id)
    if found is None or not branch_in_scope(access, MANAGE, found.branch_id):
        raise not_found(body.person_type)
    if not found.active:
        raise HTTPException(status_code=422, detail=f"{body.person_type} is not active")
    try:
        async with db.session.begin_nested():
            return await _issue(
                db, body.person_type, body.person_id, found.branch_id, body.expires_on
            )
    except IntegrityError:
        raise HTTPException(
            status_code=409, detail="an active card already exists; regenerate it instead"
        ) from None


@router.post("/cards/bulk", operation_id="idcardsBulkIssue")
async def bulk_issue(
    body: BulkIn, db: CurrentTenantDB, access: Annotated[Access, guard(MANAGE)]
) -> BulkOut:
    """Issue for everyone in a section/class (students) or branch (staff) who
    has no active card yet. People outside the caller's branches are skipped."""
    scope = scope_ids(access, MANAGE)
    if body.person_type == "student":
        if (body.section_id is None) == (body.class_id is None):
            raise HTTPException(
                status_code=422, detail="give exactly one of section_id or class_id"
            )
        rows = await db.session.execute(
            text(
                "SELECT st.id AS person_id, st.branch_id,"
                " EXISTS (SELECT 1 FROM id_cards c WHERE c.student_id = st.id"
                "         AND c.status = 'active') AS has_card"
                " FROM enrollments e JOIN students st ON st.id = e.student_id"
                " JOIN sections sec ON sec.id = e.section_id"
                " WHERE e.session_id = (SELECT id FROM academic_sessions WHERE is_current)"
                " AND e.status = 'enrolled' AND st.status = 'active'"
                " AND (CAST(:sec AS uuid) IS NULL OR e.section_id = :sec)"
                " AND (CAST(:cls AS uuid) IS NULL OR sec.class_id = :cls)"
                " AND (CAST(:scope AS uuid[]) IS NULL OR st.branch_id = ANY(:scope))"
                " ORDER BY st.first_name, st.id LIMIT :cap"
            ),
            {"sec": body.section_id, "cls": body.class_id, "scope": scope, "cap": BULK_CAP + 1},
        )
    else:
        if body.branch_id is None or body.section_id is not None or body.class_id is not None:
            raise HTTPException(status_code=422, detail="staff bulk needs branch_id only")
        rows = await db.session.execute(
            text(
                "SELECT sf.id AS person_id, sf.branch_id,"
                " EXISTS (SELECT 1 FROM id_cards c WHERE c.staff_id = sf.id"
                "         AND c.status = 'active') AS has_card"
                " FROM staff sf WHERE sf.status = 'active' AND sf.branch_id = :bid"
                " AND (CAST(:scope AS uuid[]) IS NULL OR sf.branch_id = ANY(:scope))"
                " ORDER BY sf.name, sf.id LIMIT :cap"
            ),
            {"bid": body.branch_id, "scope": scope, "cap": BULK_CAP + 1},
        )
    people = rows.all()
    if len(people) > BULK_CAP:
        raise HTTPException(status_code=422, detail=f"more than {BULK_CAP} people; split the batch")
    issued: list[IssuedCard] = []
    skipped = 0
    for row in people:
        if row.has_card:
            skipped += 1
            continue
        try:
            async with db.session.begin_nested():
                issued.append(
                    await _issue(
                        db, body.person_type, row.person_id, row.branch_id, body.expires_on
                    )
                )
        except IntegrityError:  # issued in parallel since the list was read
            skipped += 1
    return BulkOut(issued=issued, skipped=skipped)


@router.post("/cards/print-data", operation_id="idcardsPrintData")
async def print_data(
    body: PrintIn, db: CurrentTenantDB, access: Annotated[Access, guard(MANAGE)]
) -> PrintData:
    scope = scope_ids(access, MANAGE)
    rows = await db.session.execute(
        text(
            CARD_SELECT + " WHERE c.id = ANY(:ids)"
            " AND (CAST(:scope AS uuid[]) IS NULL OR c.branch_id = ANY(:scope))"
        ),
        {"ids": body.card_ids, "scope": scope},
    )
    by_id = {r.id: card_out(r) for r in rows}
    if len(by_id) != len(set(body.card_ids)):
        raise not_found("card")
    return PrintData(items=[by_id[i] for i in body.card_ids])


@router.post("/cards/{card_id}/regenerate", operation_id="idcardsRegenerateCard")
async def regenerate_card(
    card_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
    expires_on: date | None = None,
) -> IssuedCard:
    """New token + code for the same card row; the old printed card dies.
    Also reissues a revoked card. `expires_on` replaces the expiry (omit to clear)."""
    card = await _manageable_card(db, access, card_id)
    found = await person(db.session, card.person_type, card.person_id)
    # The card re-anchors to the person's CURRENT branch: a manager of only
    # the old branch must not mint a working card for someone who moved out
    # of their scope (security F3).
    if found is None or not branch_in_scope(access, MANAGE, found.branch_id):
        raise not_found("card")
    if not found.active:
        raise HTTPException(status_code=422, detail=f"{card.person_type} is not active")
    token, code = new_token(card_id), new_manual_code()
    try:
        async with db.session.begin_nested():
            await db.session.execute(
                text(
                    "UPDATE id_cards SET branch_id = :b, token_hash = :th,"
                    " manual_code_hash = :ch, status = 'active', generation = generation + 1,"
                    " regenerated_at = now(), revoked_at = NULL, expires_on = :exp"
                    " WHERE id = :id"
                ),
                {
                    "id": card_id,
                    "b": found.branch_id,
                    "th": sha256_hex(token),
                    "ch": manual_code_hash(code),
                    "exp": expires_on,
                },
            )
    except IntegrityError:
        raise HTTPException(
            status_code=409, detail="this person already has another active card"
        ) from None
    fresh = await card_by_id(db.session, card_id)
    if fresh is None:
        raise RuntimeError("regenerated card vanished")
    return IssuedCard(**fresh.model_dump(), token=token, manual_code=format_manual_code(code))


@router.post("/cards/{card_id}/revoke", operation_id="idcardsRevokeCard")
async def revoke_card(
    card_id: UUID, db: CurrentTenantDB, access: Annotated[Access, guard(MANAGE)]
) -> CardOut:
    card = await _manageable_card(db, access, card_id)
    if card.status == "active":
        await db.session.execute(
            text("UPDATE id_cards SET status = 'revoked', revoked_at = now() WHERE id = :id"),
            {"id": card_id},
        )
        fresh = await card_by_id(db.session, card_id)
        if fresh is None:
            raise RuntimeError("revoked card vanished")
        return fresh
    return card  # already revoked: idempotent
