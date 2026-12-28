"""Shared by the idcards endpoints: permissions, card tokens, person lookup.

Token format (the QR payload, no personal data):
`fss1.<card_id base64url>.<random secret base64url>.<HMAC-SHA256 base64url>`.
The signature key is derived from JWT_SECRET with a domain label, so no new
secret is needed to deploy; rotating JWT_SECRET invalidates printed cards
(regenerate them). Only sha256(token) (192-bit secret) and an HMAC of the
short manual code under its own derived key are stored, so a database leak
yields no usable card (the ~50-bit code cannot be cracked offline without
the key), and the token/code are shown once.
"""

import base64
import hashlib
import hmac
import secrets
from datetime import date, datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.rbac import Access
from app.core.schemas import ApiError

FLAG = "id_cards_qr"
VIEW = "idcards.view"
MANAGE = "idcards.manage"
SCAN = "idcards.scan"

# A repeat scan in the same direction inside this window is a duplicate.
DUPLICATE_WINDOW_SECONDS = 120

PersonType = Literal["student", "staff"]

ERRORS: dict[int | str, dict[str, object]] = {
    403: {"model": ApiError, "description": "Permission denied or feature off"},
    404: {"model": ApiError, "description": "Not found (also outside your branches)"},
    409: {"model": ApiError, "description": "Conflict (e.g. an active card already exists)"},
    422: {"model": ApiError, "description": "Invalid card, person or scan"},
}


def scope_ids(access: Access, key: str) -> list[UUID] | None:
    """Branch ids where the user holds `key`; None = all branches."""
    ids = access.allowed_branch_ids(key)
    return None if ids is None else sorted(ids)


# ---- tokens and manual codes ----

# No 0/O/1/I: the code is read aloud and typed at the gate.
_CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"
_CODE_LENGTH = 10  # ~49 bits; online-only, behind an authenticated scan permission


def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def _unb64(value: str) -> bytes:
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


def _derived_key(label: bytes) -> bytes:
    secret = get_settings().jwt_secret.get_secret_value().encode()
    return hmac.new(secret, label, hashlib.sha256).digest()


def _signing_key() -> bytes:
    return _derived_key(b"fss-id-card-v1")


def sha256_hex(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def manual_code_hash(code: str) -> str:
    """HMAC of the normalized manual code under its own domain label.

    The code is only ~50 bits, so an unsalted sha256 would be crackable
    offline from a leaked database; keyed HMAC is not, without JWT_SECRET.
    """
    key = _derived_key(b"fss-id-card-manual-v1")
    return hmac.new(key, code.encode(), hashlib.sha256).hexdigest()


def new_token(card_id: UUID) -> str:
    body = f"fss1.{_b64(card_id.bytes)}.{_b64(secrets.token_bytes(24))}"
    sig = hmac.new(_signing_key(), body.encode(), hashlib.sha256).digest()
    return f"{body}.{_b64(sig)}"


def parse_token(token: str) -> UUID | None:
    """The card id of a well-formed, correctly signed token; None if tampered."""
    parts = token.strip().split(".")
    if len(parts) != 4 or parts[0] != "fss1":
        return None
    body = ".".join(parts[:3])
    expected = hmac.new(_signing_key(), body.encode(), hashlib.sha256).digest()
    try:
        if not hmac.compare_digest(expected, _unb64(parts[3])):
            return None
        return UUID(bytes=_unb64(parts[1]))
    except ValueError:  # bad base64 (binascii.Error) / bad uuid length
        return None


def new_manual_code() -> str:
    return "".join(secrets.choice(_CODE_ALPHABET) for _ in range(_CODE_LENGTH))


def format_manual_code(code: str) -> str:
    return f"{code[:4]}-{code[4:8]}-{code[8:]}"


def normalize_manual_code(value: str) -> str:
    return "".join(c for c in value.upper() if c.isalnum())


# ---- schemas ----


class CardOut(BaseModel):
    id: UUID
    person_type: PersonType
    person_id: UUID
    person_name: str
    person_no: str  # admission_no (student) or employee_no (staff)
    branch_id: UUID
    branch_name: str
    class_name: str | None  # students: current-session class/section, else None
    section_name: str | None
    status: Literal["active", "revoked"]
    generation: int
    issued_at: datetime
    regenerated_at: datetime | None
    revoked_at: datetime | None
    expires_on: date | None


class IssuedCard(CardOut):
    """Issue/regenerate response: the only time the token and code are shown."""

    token: str  # print this as the QR code
    manual_code: str  # printed on the card for the typed fallback


class CardPage(BaseModel):
    items: list[CardOut]
    total: int
    page: int
    page_size: int


class PrintData(BaseModel):
    """Reprint check data. The token is never re-shown (hash only): to reprint
    a working card, regenerate it and print the new token."""

    items: list[CardOut]


Page = Annotated[int, Field(ge=1)]
PageSize = Annotated[int, Field(ge=1, le=200)]


# ---- person lookup (core tables, read with SQL; no module imports) ----

_PERSON = (
    "SELECT 'student' AS person_type, st.id AS person_id,"
    " trim(st.first_name || ' ' || coalesce(st.last_name, '')) AS person_name,"
    " st.admission_no AS person_no, st.branch_id, st.status = 'active' AS active"
    " FROM students st WHERE st.id = :pid"
    " UNION ALL"
    " SELECT 'staff', sf.id, sf.name, sf.employee_no, sf.branch_id, sf.status = 'active'"
    " FROM staff sf WHERE sf.id = :pid"
)


async def person(session: AsyncSession, person_type: PersonType, person_id: UUID) -> Any:
    row = (await session.execute(text(_PERSON), {"pid": person_id})).first()
    return row if row is not None and row.person_type == person_type else None


CARD_SELECT = (
    "SELECT c.id, c.person_type,"
    " coalesce(c.student_id, c.staff_id) AS person_id,"
    " coalesce(trim(st.first_name || ' ' || coalesce(st.last_name, '')), sf.name)"
    "   AS person_name,"
    " coalesce(st.admission_no, sf.employee_no) AS person_no,"
    " c.branch_id, b.name AS branch_name, cls.name AS class_name, sec.name AS section_name,"
    " c.status, c.generation, c.issued_at, c.regenerated_at, c.revoked_at, c.expires_on"
    " FROM id_cards c"
    " JOIN branches b ON b.id = c.branch_id"
    " LEFT JOIN students st ON st.id = c.student_id"
    " LEFT JOIN staff sf ON sf.id = c.staff_id"
    " LEFT JOIN enrollments e ON e.student_id = c.student_id AND e.status = 'enrolled'"
    "   AND e.session_id = (SELECT id FROM academic_sessions WHERE is_current)"
    " LEFT JOIN sections sec ON sec.id = e.section_id"
    " LEFT JOIN classes cls ON cls.id = sec.class_id"
)


CARD_COUNT = (
    "SELECT count(*) FROM id_cards c"
    " LEFT JOIN students st ON st.id = c.student_id"
    " LEFT JOIN staff sf ON sf.id = c.staff_id"
    " LEFT JOIN enrollments e ON e.student_id = c.student_id AND e.status = 'enrolled'"
    "   AND e.session_id = (SELECT id FROM academic_sessions WHERE is_current)"
)


def card_out(row: Any) -> CardOut:
    return CardOut(**row._asdict())


async def card_by_id(session: AsyncSession, card_id: UUID) -> CardOut | None:
    row = (await session.execute(text(CARD_SELECT + " WHERE c.id = :id"), {"id": card_id})).first()
    return card_out(row) if row is not None else None
