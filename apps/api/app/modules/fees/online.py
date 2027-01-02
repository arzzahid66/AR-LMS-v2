"""Online fees (Phase 2): parents pay the school's own JazzCash / Easypaisa /
bank account, upload proof, and the office verifies it into the ledger.

Gated by the fees module plus flag `online_fees` (both must be on). There is
no merchant/gateway account and no auto-verification: a submission is a
claim (pending) until a person with fees.manage checks the proof against
the school's account and verifies it. Verification inserts an ordinary
payment + allocation to the chosen challan (insert/reverse only, bigint
paisa); rejecting or reversing needs a reason. Destination accounts are
changed only with fees.approve school-wide (admin/principal), never by the
accountant who verifies against them.

Proof files: base64 in JSON (no multipart dependency; the body is read
before the database transaction, app/core/body.py). Images are sniffed by
magic bytes, decoded and re-encoded (metadata/polyglot payloads die there,
logo precedent); PDFs must carry the header/EOF and no active content.
Bytes go to the private R2 bucket when configured (migration 0076;
`online_payment_proofs.storage_key` set, `data` NULL), else the DB bytea
fallback; old DB rows keep serving. Either way they are served no-store
with nosniff + CSP sandbox through these authorised endpoints only —
never a public or signed URL — to the office in branch scope or the
submitting parent.
"""

import base64
import binascii
import hashlib
import io
import re
from datetime import date, datetime, timedelta
from typing import Annotated, Any, Literal
from uuid import UUID, uuid4

import anyio
from fastapi import APIRouter, Depends, HTTPException, Query, Response
from PIL import Image, ImageOps
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from app.core.body import body_first
from app.core.flags import require_flag
from app.core.gate import Gate
from app.core.identity import mask_tail
from app.core.logo import sniff
from app.core.parents import MyChild, no_store
from app.core.ratelimit import FixedWindowLimiter
from app.core.rbac import Access, branch_in_scope, guard, not_found
from app.core.schemas import ApiError
from app.core.storage import (
    StorageError,
    delete_object_best_effort,
    fetch_object,
    payment_proof_key,
    put_object_or_none,
)
from app.core.tenancy import CurrentTenantDB
from app.modules.fees.common import (
    APPROVE,
    ERRORS,
    MANAGE,
    MAX_AMOUNT,
    REVERSE,
    VIEW,
    NoNul,
    Reason,
    challans,
    conflict,
    next_number,
    school_today,
    scope_ids,
)
from app.modules.fees.payments import _lock_challans, reverse

FLAG = "online_fees"
OnlineMethod = Literal["jazzcash", "easypaisa", "bank"]
Status = Literal["pending", "verified", "rejected", "reversed"]
METHODS: tuple[OnlineMethod, ...] = ("jazzcash", "easypaisa", "bank")

MAX_PROOF_BYTES = 2 * 1024 * 1024
MAX_PROOF_PIXELS = 25_000_000
STORED_MAX_SIDE = 1600
MAX_PENDING_PER_CHILD = 5
_REFERENCE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9\-_/ ]{2,63}$")
_PHONE_RE = re.compile(r"^\+?[0-9][0-9 \-]{8,18}$")
_PDF_ACTIVE = (b"/JavaScript", b"/JS", b"/OpenAction", b"/AA", b"/Launch", b"/EmbeddedFile")

# Best-effort brake on proof floods (per process, ratelimit precedent); the
# pending-per-child cap in the database is the authoritative limit.
_submit_limiter = FixedWindowLimiter(limit=20, window_seconds=3600)

office_router = APIRouter(
    prefix="/online",
    tags=["fees: online"],
    responses=ERRORS,
    dependencies=[Depends(require_flag(FLAG))],
)


def _body_limit(name: str) -> int:
    # base64 proof (2 MB decoded) plus the JSON around it
    return 3 * 1024 * 1024 if name == "submit_online_payment" else 64 * 1024


parent_router = APIRouter(
    tags=["parent: online fees"],
    # the body is read before any database connection is taken (app/core/body.py)
    route_class=body_first(
        _body_limit, "the proof file is too large: 2 MB at most", Gate(), frozenset()
    ),
    dependencies=[Depends(require_flag(FLAG)), Depends(no_store)],
    responses={
        403: {"model": ApiError, "description": "Not a parent, or online fees off"},
        404: {"model": ApiError, "description": "Not your child, or no such challan"},
        409: {"model": ApiError, "description": "Duplicate reference or balance changed"},
        422: {"model": ApiError, "description": "Invalid payment or proof file"},
    },
)


# ---------------------------------------------------------------- schemas


class AccountIn(BaseModel):
    account_title: Annotated[str, Field(min_length=1, max_length=120), NoNul]
    account_number: Annotated[str, Field(min_length=4, max_length=64), NoNul]
    bank_name: Annotated[str, Field(max_length=120), NoNul] | None = None
    instructions: Annotated[str, Field(max_length=1000), NoNul] = ""
    is_enabled: bool = False

    @field_validator("account_title", "account_number", "instructions")
    @classmethod
    def _trim(cls, value: str) -> str:
        return value.strip()

    @field_validator("bank_name")
    @classmethod
    def _trim_bank(cls, value: str | None) -> str | None:
        return (value or "").strip() or None


class AccountOut(BaseModel):
    method: OnlineMethod
    account_title: str
    account_number: str
    bank_name: str | None
    instructions: str
    is_enabled: bool


class SubmitIn(BaseModel):
    challan_id: UUID
    method: OnlineMethod
    amount_minor: Annotated[int, Field(strict=True, gt=0, le=MAX_AMOUNT)]
    reference: Annotated[str, Field(min_length=3, max_length=64), NoNul]
    payer_name: Annotated[str, Field(max_length=120), NoNul] | None = None
    payer_phone: Annotated[str, Field(max_length=20), NoNul] | None = None
    paid_on: date
    proof_base64: str = Field(min_length=1, max_length=2_900_000)
    idempotency_key: UUID

    @field_validator("reference")
    @classmethod
    def _reference(cls, value: str) -> str:
        value = " ".join(value.split())
        if not _REFERENCE_RE.match(value):
            raise ValueError("use the transaction/reference id from your payment app")
        return value

    @field_validator("payer_name")
    @classmethod
    def _payer_name(cls, value: str | None) -> str | None:
        return (value or "").strip() or None

    @field_validator("payer_phone")
    @classmethod
    def _payer_phone(cls, value: str | None) -> str | None:
        value = (value or "").strip() or None
        if value is not None and not _PHONE_RE.match(value):
            raise ValueError("enter a valid phone number")
        return value


class DecisionIn(BaseModel):
    reason: Reason


class SubmissionOut(BaseModel):
    id: UUID
    student_id: UUID
    student_name: str
    admission_no: str
    class_label: str | None
    challan_id: UUID
    challan_no: str
    period: str
    method: OnlineMethod
    amount_minor: int
    reference: str
    payer_name: str | None
    payer_phone: str | None  # masked unless fees.manage in the branch (parent: own, whole)
    paid_on: date
    status: Status  # effective: a ledger reversal of the payment shows reversed
    decision_reason: str | None
    decided_at: datetime | None
    receipt_no: str | None  # set once verified
    proof_content_type: str
    submitted_at: datetime
    can_verify: bool = False
    can_reverse: bool = False


class SubmissionPage(BaseModel):
    items: list[SubmissionOut]
    total: int
    page: int
    page_size: int


class ParentOnline(BaseModel):
    accounts: list[AccountOut]  # enabled only, own school only
    submissions: list[SubmissionOut]


# ---------------------------------------------------------------- proof files


class ProofError(ValueError):
    """The proof file is not acceptable; the message is shown to the parent."""


def process_proof(raw: bytes) -> tuple[bytes, str]:
    """Validate + normalise a proof upload. Returns (stored bytes, content type)."""
    if not raw:
        raise ProofError("attach the payment proof (screenshot or PDF)")
    if len(raw) > MAX_PROOF_BYTES:
        raise ProofError("the proof file is too large: 2 MB at most")
    if raw.startswith(b"%PDF-"):
        return _process_pdf(raw), "application/pdf"
    kind = sniff(raw)
    if kind not in ("image/png", "image/jpeg", "image/webp"):
        raise ProofError("use a PNG, JPG or WebP screenshot, or a PDF receipt")
    return _process_image(raw, kind), kind


def _process_pdf(raw: bytes) -> bytes:
    if b"%%EOF" not in raw[-2048:]:
        raise ProofError("that PDF could not be read: try another file")
    if any(marker in raw for marker in _PDF_ACTIVE):
        raise ProofError("that PDF is not allowed: send a plain receipt PDF or a screenshot")
    return raw


def _process_image(raw: bytes, kind: str) -> bytes:
    try:
        with Image.open(io.BytesIO(raw)) as probe:
            width, height = probe.size
            if probe.format not in ("PNG", "JPEG", "WEBP"):
                raise ProofError("use a PNG, JPG or WebP screenshot, or a PDF receipt")
            if width < 50 or height < 50 or width * height > MAX_PROOF_PIXELS:
                raise ProofError("that image is too small or too large to read")
            probe.verify()
        with Image.open(io.BytesIO(raw)) as image:
            image.seek(0)  # animated uploads keep their first frame only
            frame = ImageOps.exif_transpose(image)
            frame.load()
            frame = frame.copy()
    except ProofError:
        raise
    except Exception as exc:  # truncated/corrupt/bomb: one plain refusal
        raise ProofError("that image could not be read: try another file") from exc
    if max(frame.size) > STORED_MAX_SIDE:
        frame.thumbnail((STORED_MAX_SIDE, STORED_MAX_SIDE), Image.Resampling.LANCZOS)
    out = io.BytesIO()
    if kind == "image/jpeg":
        frame.convert("RGB").save(out, "JPEG", quality=88, optimize=True, progressive=True)
    elif kind == "image/webp":
        frame.save(out, "WEBP", quality=88, method=6)
    else:
        if frame.mode not in ("RGB", "RGBA", "L", "LA", "P"):
            frame = frame.convert("RGBA")
        frame.save(out, "PNG", optimize=True)
    stored = out.getvalue()
    if len(stored) > MAX_PROOF_BYTES:
        raise ProofError("the proof file is too large: 2 MB at most")
    return stored


def _proof_response(data: bytes, content_type: str) -> Response:
    disposition = "inline" if content_type.startswith("image/") else "attachment"
    return Response(
        content=data,
        media_type=content_type,
        headers={
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "sandbox",
            "Content-Disposition": f'{disposition}; filename="payment-proof"',
        },
    )


async def _serve_proof(row: Any, tenant_id: UUID) -> Response:
    """Proof bytes from DB (old/fallback rows) or R2, same safe headers."""
    if row.data is not None:
        return _proof_response(bytes(row.data), row.content_type)
    try:
        data = await fetch_object(
            row.storage_key,
            tenant_id,
            max_bytes=row.byte_size,
            expected_sha256=row.sha256,
        )
    except StorageError:
        raise HTTPException(status_code=502, detail="payment proof unavailable") from None
    return _proof_response(data, row.content_type)


# ---------------------------------------------------------------- reads

_SELECT = (
    "SELECT s.id, s.student_id,"
    " trim(st.first_name || ' ' || coalesce(st.last_name, '')) AS student_name,"
    " st.admission_no,"
    " CASE WHEN c.id IS NULL THEN NULL ELSE c.name || ' - ' || sec.name END AS class_label,"
    " s.challan_id, ch.challan_no, ch.period, s.method, s.amount_minor, s.reference,"
    " s.payer_name, s.payer_phone, s.paid_on,"
    " CASE WHEN s.status = 'verified' AND EXISTS (SELECT 1 FROM payments r"
    "   WHERE r.reverses_payment_id = s.payment_id) THEN 'reversed'"
    "  ELSE s.status END AS status,"
    " s.decision_reason, s.decided_at, p.receipt_no,"
    " pr.content_type AS proof_content_type, s.created_at AS submitted_at, s.branch_id"
    " FROM online_payment_submissions s"
    " JOIN students st ON st.id = s.student_id"
    " JOIN fee_challans ch ON ch.id = s.challan_id"
    " JOIN sections sec ON sec.id = ch.section_id"
    " JOIN classes c ON c.id = sec.class_id"
    " JOIN online_payment_proofs pr ON pr.submission_id = s.id"
    " LEFT JOIN payments p ON p.id = s.payment_id"
)


def _out(row: Any, access: Access | None = None) -> SubmissionOut:
    data = {k: v for k, v in row._asdict().items() if k not in ("branch_id", "n")}
    if access is not None and not branch_in_scope(access, MANAGE, row.branch_id):
        # fees.view without fees.manage in the branch: the payer's phone is
        # masked, the same rule as guardian/user contact details. The parent
        # paths pass no access (own submissions stay whole); verify/reject
        # callers hold fees.manage in the branch and stay whole too.
        data["payer_phone"] = mask_tail(data["payer_phone"], 3)
    out = SubmissionOut(**data)
    if access is not None:
        out.can_verify = out.status == "pending" and branch_in_scope(access, MANAGE, row.branch_id)
        out.can_reverse = out.status == "verified" and branch_in_scope(
            access, REVERSE, row.branch_id
        )
    return out


async def _submission(db: CurrentTenantDB, submission_id: UUID) -> Any | None:
    return (
        await db.session.execute(text(_SELECT + " WHERE s.id = :id"), {"id": submission_id})
    ).first()


async def _accounts(db: CurrentTenantDB, *, enabled_only: bool) -> list[AccountOut]:
    rows = (
        await db.session.execute(
            text(
                "SELECT method, account_title, account_number, bank_name, instructions,"
                " is_enabled FROM online_payment_accounts"
                " WHERE (NOT :enabled OR is_enabled)"
                " ORDER BY CASE method WHEN 'jazzcash' THEN 0 WHEN 'easypaisa' THEN 1"
                "  ELSE 2 END"
            ),
            {"enabled": enabled_only},
        )
    ).all()
    return [AccountOut.model_validate(r, from_attributes=True) for r in rows]


# ---------------------------------------------------------------- office: accounts


@office_router.get("/accounts", operation_id="listOnlinePaymentAccounts")
async def list_accounts(db: CurrentTenantDB, _: Annotated[Access, guard(VIEW)]) -> list[AccountOut]:
    """All three methods; ones never set up come back disabled and empty."""
    found = {a.method: a for a in await _accounts(db, enabled_only=False)}
    return [
        found.get(
            method,
            AccountOut(
                method=method,
                account_title="",
                account_number="",
                bank_name=None,
                instructions="",
                is_enabled=False,
            ),
        )
        for method in METHODS
    ]


@office_router.put("/accounts/{method}", operation_id="saveOnlinePaymentAccount")
async def save_account(
    method: OnlineMethod,
    body: AccountIn,
    db: CurrentTenantDB,
    _: Annotated[Access, guard(APPROVE, school_wide=True)],
) -> AccountOut:
    """Set the school's destination account for one method. Admin/principal
    only (fees.approve, all branches): the person verifying payments must
    not be able to redirect where parents send money."""
    if method == "bank" and not body.bank_name:
        raise HTTPException(status_code=422, detail="enter the bank name")
    row = (
        await db.session.execute(
            text(
                "INSERT INTO online_payment_accounts"
                " (method, account_title, account_number, bank_name, instructions, is_enabled)"
                " VALUES (:m, :t, :n, :b, :i, :e)"
                " ON CONFLICT (tenant_id, method) DO UPDATE SET"
                " account_title = EXCLUDED.account_title,"
                " account_number = EXCLUDED.account_number,"
                " bank_name = EXCLUDED.bank_name,"
                " instructions = EXCLUDED.instructions,"
                " is_enabled = EXCLUDED.is_enabled"
                " RETURNING method, account_title, account_number, bank_name,"
                " instructions, is_enabled"
            ),
            {
                "m": method,
                "t": body.account_title,
                "n": body.account_number,
                "b": body.bank_name if method == "bank" else None,
                "i": body.instructions,
                "e": body.is_enabled,
            },
        )
    ).one()
    return AccountOut.model_validate(row, from_attributes=True)


# ---------------------------------------------------------------- office: queue


@office_router.get("/submissions", operation_id="listOnlinePaymentSubmissions")
async def list_submissions(
    db: CurrentTenantDB,
    access: Annotated[Access, guard(VIEW)],
    status: Status | None = None,
    page: Annotated[int, Query(ge=1, le=1000)] = 1,
    page_size: Annotated[int, Query(ge=1, le=100)] = 25,
) -> SubmissionPage:
    scope = scope_ids(access, VIEW)
    where = (
        " WHERE (CAST(:scope AS uuid[]) IS NULL OR s.branch_id = ANY(:scope))"
        " AND (CAST(:status AS text) IS NULL OR"
        "  CASE WHEN s.status = 'verified' AND EXISTS (SELECT 1 FROM payments r"
        "    WHERE r.reverses_payment_id = s.payment_id) THEN 'reversed'"
        "   ELSE s.status END = :status)"
    )
    params = {"scope": scope, "status": status}
    rows = (
        await db.session.execute(
            text(
                _SELECT.replace("SELECT s.id,", "SELECT count(*) OVER () AS n, s.id,", 1)
                + where
                + " ORDER BY (s.status = 'pending') DESC, s.created_at DESC, s.id DESC"
                " LIMIT :lim OFFSET :off"
            ),
            {**params, "lim": page_size, "off": (page - 1) * page_size},
        )
    ).all()
    return SubmissionPage(
        items=[_out(r, access) for r in rows],
        total=rows[0].n if rows else 0,
        page=page,
        page_size=page_size,
    )


async def _in_scope(db: CurrentTenantDB, access: Access, key: str, submission_id: UUID) -> Any:
    row = await _submission(db, submission_id)
    if row is None or not branch_in_scope(access, key, row.branch_id):
        raise not_found("submission")
    return row


@office_router.get("/submissions/{submission_id}", operation_id="getOnlinePaymentSubmission")
async def get_submission(
    submission_id: UUID, db: CurrentTenantDB, access: Annotated[Access, guard(VIEW)]
) -> SubmissionOut:
    return _out(await _in_scope(db, access, VIEW, submission_id), access)


@office_router.get(
    "/submissions/{submission_id}/proof",
    operation_id="getOnlinePaymentProof",
    response_class=Response,
)
async def get_proof(
    submission_id: UUID, db: CurrentTenantDB, access: Annotated[Access, guard(VIEW)]
) -> Response:
    await _in_scope(db, access, VIEW, submission_id)
    row = (
        await db.session.execute(
            text(
                "SELECT data, storage_key, byte_size, content_type, sha256"
                " FROM online_payment_proofs WHERE submission_id = :id"
            ),
            {"id": submission_id},
        )
    ).one()
    return await _serve_proof(row, db.tenant_id)


async def _lock_submission(db: CurrentTenantDB, submission_id: UUID) -> Any:
    """Row-lock the claim: two verifies of the same submission serialise here,
    and the loser re-reads the decided status instead of double-allocating."""
    row = (
        await db.session.execute(
            text(
                "SELECT id, student_id, challan_id, branch_id, method, amount_minor,"
                " reference, status, payment_id FROM online_payment_submissions"
                " WHERE id = :id FOR UPDATE"
            ),
            {"id": submission_id},
        )
    ).first()
    if row is None:
        raise not_found("submission")
    return row


@office_router.post("/submissions/{submission_id}/verify", operation_id="verifyOnlinePayment")
async def verify_submission(
    submission_id: UUID, db: CurrentTenantDB, access: Annotated[Access, guard(MANAGE)]
) -> SubmissionOut:
    """Allocate the claimed amount to its challan as a normal ledger payment.
    Idempotent: verifying an already-verified claim returns it unchanged."""
    await _in_scope(db, access, MANAGE, submission_id)
    claim = await _lock_submission(db, submission_id)
    if claim.status == "verified":
        return _out(await _submission(db, submission_id), access)
    if claim.status != "pending":
        raise conflict(f"this payment is already {claim.status}")
    await _lock_challans(db.session, claim.student_id)
    today = await school_today(db.session)
    found = await challans(db.session, today, None, id=claim.challan_id)
    if not found.items or found.items[0].status == "void":
        raise conflict("the challan is no longer open; reject this payment with a reason")
    challan = found.items[0]
    if claim.amount_minor > challan.balance_minor:
        raise conflict(
            "the amount is more than the challan balance now;"
            " reject it with a reason and ask the parent to pay the balance"
        )
    payment_id: UUID = (
        await db.session.execute(
            text(
                "INSERT INTO payments (receipt_no, student_id, method, amount_minor,"
                " reference, received_by, idempotency_key)"
                " VALUES (:no, :s, :m, :a, :ref, :by, :k) RETURNING id"
            ),
            {
                "no": await next_number(db.session, "receipt", "RCP"),
                "s": claim.student_id,
                "m": claim.method,
                "a": claim.amount_minor,
                "ref": claim.reference,
                "by": access.user_id,
                # the claim itself is the idempotency key: a raced second
                # verify can never insert a second payment for it
                "k": claim.id,
            },
        )
    ).scalar_one()
    await db.session.execute(
        text(
            "INSERT INTO payment_allocations (payment_id, challan_id, amount_minor)"
            " VALUES (:p, :c, :a)"
        ),
        {"p": payment_id, "c": claim.challan_id, "a": claim.amount_minor},
    )
    await db.session.execute(
        text(
            "UPDATE online_payment_submissions SET status = 'verified',"
            " decided_by = :by, decided_at = now(), payment_id = :p WHERE id = :id"
        ),
        {"by": access.user_id, "p": payment_id, "id": submission_id},
    )
    return _out(await _submission(db, submission_id), access)


@office_router.post("/submissions/{submission_id}/reject", operation_id="rejectOnlinePayment")
async def reject_submission(
    submission_id: UUID,
    body: DecisionIn,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> SubmissionOut:
    await _in_scope(db, access, MANAGE, submission_id)
    claim = await _lock_submission(db, submission_id)
    if claim.status == "rejected":
        return _out(await _submission(db, submission_id), access)
    if claim.status != "pending":
        raise conflict(f"this payment is already {claim.status}; reverse it instead")
    await db.session.execute(
        text(
            "UPDATE online_payment_submissions SET status = 'rejected',"
            " decision_reason = :r, decided_by = :by, decided_at = now() WHERE id = :id"
        ),
        {"r": body.reason, "by": access.user_id, "id": submission_id},
    )
    return _out(await _submission(db, submission_id), access)


@office_router.post("/submissions/{submission_id}/reverse", operation_id="reverseOnlinePayment")
async def reverse_submission(
    submission_id: UUID,
    body: DecisionIn,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(REVERSE)],
) -> SubmissionOut:
    """Undo a verified online payment with a reversing ledger entry (the
    original payment and claim stay visible, marked reversed)."""
    await _in_scope(db, access, REVERSE, submission_id)
    claim = await _lock_submission(db, submission_id)
    if claim.status == "reversed":
        return _out(await _submission(db, submission_id), access)
    if claim.status != "verified":
        raise conflict(f"a {claim.status} payment cannot be reversed")
    already = (
        await db.session.execute(
            text("SELECT id FROM payments WHERE reverses_payment_id = :p"),
            {"p": claim.payment_id},
        )
    ).scalar_one_or_none()
    reversal_id = already or await reverse(
        db.session, claim.payment_id, body.reason, access.user_id
    )
    await db.session.execute(
        text(
            "UPDATE online_payment_submissions SET status = 'reversed',"
            " decision_reason = :r, decided_by = :by, decided_at = now(),"
            " reversal_payment_id = :rev WHERE id = :id"
        ),
        {"r": body.reason, "by": access.user_id, "rev": reversal_id, "id": submission_id},
    )
    return _out(await _submission(db, submission_id), access)


# ---------------------------------------------------------------- parent


@parent_router.get("/children/{student_id}/online-fees", operation_id="getMyChildOnlineFees")
async def get_my_child_online_fees(student_id: MyChild, db: CurrentTenantDB) -> ParentOnline:
    rows = (
        await db.session.execute(
            text(_SELECT + " WHERE s.student_id = :s ORDER BY s.created_at DESC, s.id DESC"),
            {"s": student_id},
        )
    ).all()
    return ParentOnline(
        accounts=await _accounts(db, enabled_only=True),
        submissions=[_out(r) for r in rows],
    )


@parent_router.post(
    "/children/{student_id}/online-fees",
    status_code=201,
    operation_id="submitOnlinePayment",
)
async def submit_online_payment(
    student_id: MyChild, body: SubmitIn, response: Response, db: CurrentTenantDB
) -> SubmissionOut:
    """Submit a payment claim with proof. Nothing is allocated until the
    office verifies it; the parent sees pending/verified/rejected/reversed."""
    assert db.user_id is not None  # noqa: S101 (MyChild authenticated the parent)
    if not _submit_limiter.allow(f"{db.tenant_id}:{db.user_id}"):
        raise HTTPException(
            status_code=429,
            detail="too many submissions; please wait and try again",
            headers={"Retry-After": "3600"},
        )
    try:
        raw = base64.b64decode(body.proof_base64, validate=True)
    except (binascii.Error, ValueError):
        raise HTTPException(status_code=422, detail="the proof file could not be read") from None
    try:
        stored, content_type = await anyio.to_thread.run_sync(process_proof, raw)
    except ProofError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from None
    sha = hashlib.sha256(stored).hexdigest()

    earlier = (
        await db.session.execute(
            text(
                "SELECT s.id, s.student_id, s.challan_id, s.method, s.amount_minor,"
                " s.reference, s.paid_on, pr.sha256 FROM online_payment_submissions s"
                " JOIN online_payment_proofs pr ON pr.submission_id = s.id"
                " WHERE s.idempotency_key = :k"
            ),
            {"k": body.idempotency_key},
        )
    ).first()
    if earlier is not None:
        same = (
            earlier.student_id,
            earlier.challan_id,
            earlier.method,
            earlier.amount_minor,
            earlier.reference,
            earlier.paid_on,
            earlier.sha256,
        ) == (
            student_id,
            body.challan_id,
            body.method,
            body.amount_minor,
            body.reference,
            body.paid_on,
            sha,
        )
        if not same:
            raise conflict("this request key was already used for a different payment")
        response.status_code = 200
        row = await _submission(db, earlier.id)
        assert row is not None  # noqa: S101
        return _out(row)

    today = await school_today(db.session)
    if body.paid_on > today or body.paid_on < today - timedelta(days=366):
        raise HTTPException(status_code=422, detail="enter the date you actually paid")
    account = (
        await db.session.execute(
            text("SELECT 1 FROM online_payment_accounts WHERE method = :m AND is_enabled"),
            {"m": body.method},
        )
    ).first()
    if account is None:
        raise HTTPException(
            status_code=422, detail="this payment method is not available right now"
        )
    student = (
        await db.session.execute(
            text("SELECT branch_id FROM students WHERE id = :s"), {"s": student_id}
        )
    ).one()
    found = await challans(db.session, today, None, id=body.challan_id)
    if (
        not found.items
        or found.items[0].student_id != student_id
        or found.items[0].status == "void"
    ):
        raise not_found("challan")
    if body.amount_minor > found.items[0].balance_minor:
        raise HTTPException(
            status_code=422, detail="the amount is more than this challan's balance"
        )
    pending = (
        await db.session.execute(
            text(
                "SELECT count(*) FROM online_payment_submissions"
                " WHERE student_id = :s AND status = 'pending'"
            ),
            {"s": student_id},
        )
    ).scalar_one()
    if pending >= MAX_PENDING_PER_CHILD:
        raise conflict("the school is still checking earlier payments for this child")

    # R2 first (key carries the submission id), DB row second; if the
    # insert loses a race the object is deleted again below. No R2 env or
    # an R2 failure falls back to DB bytes so the claim is never lost.
    submission_id = uuid4()
    storage_key = await put_object_or_none(
        payment_proof_key(db.tenant_id, submission_id, content_type), stored, content_type
    )
    try:
        async with db.session.begin_nested():
            await db.session.execute(
                text(
                    "INSERT INTO online_payment_submissions"
                    " (id, student_id, challan_id, branch_id, submitted_by, method,"
                    "  amount_minor, reference, payer_name, payer_phone, paid_on,"
                    "  idempotency_key)"
                    " VALUES (:id, :s, :c, :b, :by, :m, :a, :ref, :pn, :pp, :on, :k)"
                ),
                {
                    "id": submission_id,
                    "s": student_id,
                    "c": body.challan_id,
                    "b": student.branch_id,
                    "by": db.user_id,
                    "m": body.method,
                    "a": body.amount_minor,
                    "ref": body.reference,
                    "pn": body.payer_name,
                    "pp": body.payer_phone,
                    "on": body.paid_on,
                    "k": body.idempotency_key,
                },
            )
            await db.session.execute(
                text(
                    "INSERT INTO online_payment_proofs"
                    " (submission_id, content_type, byte_size, sha256, data, storage_key)"
                    " VALUES (:s, :t, :n, :h, CAST(:d AS bytea), CAST(:key AS text))"
                ),
                {
                    "s": submission_id,
                    "t": content_type,
                    "n": len(stored),
                    "h": sha,
                    "d": None if storage_key else stored,
                    "key": storage_key,
                },
            )
    except IntegrityError:
        # The insert lost a race: our R2 object belongs to no row, remove it.
        await delete_object_best_effort(storage_key, db.tenant_id)
        # A raced retry with the same idempotency key returns its claim;
        # anything else is the duplicate-reference guard.
        raced = (
            await db.session.execute(
                text("SELECT id FROM online_payment_submissions WHERE idempotency_key = :k"),
                {"k": body.idempotency_key},
            )
        ).scalar_one_or_none()
        if raced is not None:
            response.status_code = 200
            row = await _submission(db, raced)
            assert row is not None  # noqa: S101
            return _out(row)
        raise conflict(
            "this transaction/reference id was already submitted; check your payment status below"
        ) from None
    row = await _submission(db, submission_id)
    assert row is not None  # noqa: S101
    return _out(row)


@parent_router.get(
    "/children/{student_id}/online-fees/{submission_id}/proof",
    operation_id="getMyChildOnlinePaymentProof",
    response_class=Response,
)
async def get_my_child_proof(
    student_id: MyChild, submission_id: UUID, db: CurrentTenantDB
) -> Response:
    row = (
        await db.session.execute(
            text(
                "SELECT pr.data, pr.storage_key, pr.byte_size, pr.content_type, pr.sha256"
                " FROM online_payment_proofs pr"
                " JOIN online_payment_submissions s ON s.id = pr.submission_id"
                " WHERE s.id = :id AND s.student_id = :s"
            ),
            {"id": submission_id, "s": student_id},
        )
    ).first()
    if row is None:
        raise not_found("submission")
    return await _serve_proof(row, db.tenant_id)
