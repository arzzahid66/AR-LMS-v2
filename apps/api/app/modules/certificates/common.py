"""Shared by the certificates endpoints: permissions, schemas, verify codes.

Verify code (printed as a QR + short text, no personal data):
`<certificate id base64url>.<HMAC-SHA256(certificate id) truncated base64url>`.
The key is derived from JWT_SECRET with a domain label (idcards precedent),
so nothing secret is stored and the office/parent print view can recompute
the same code for a reprint. Rotating JWT_SECRET invalidates printed QRs.
Anyone holding the code can confirm the certificate on the school's own
host; the answer carries only what is printed on the paper (school, type,
student name, serial, issue date, issued/revoked) — never phone/CNIC/DOB.
"""

import base64
import hashlib
import hmac
import re
from datetime import date, datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import BaseModel, Field, field_validator
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.push_text import resolve_push_locale
from app.core.rbac import Access
from app.core.schemas import ApiError

FLAG = "student_certificates"
VIEW = "certificates.view"
MANAGE = "certificates.manage"

Kind = Literal["character", "bonafide", "achievement", "leaving", "custom"]
Orientation = Literal["portrait", "landscape"]

# Wording placeholders an office template may use; anything else is refused
# at save time so a typo never reaches a printed certificate.
PLACEHOLDERS = (
    "student_name",
    "admission_no",
    "class",
    "school_name",
    "date",
    "serial",
    "reason",
)
_PLACEHOLDER_RE = re.compile(r"\{([a-z_]+)\}")

ERRORS: dict[int | str, dict[str, object]] = {
    403: {"model": ApiError, "description": "Permission denied or feature off"},
    404: {"model": ApiError, "description": "Not found (also outside your branches)"},
    409: {"model": ApiError, "description": "Conflict (e.g. a template name already exists)"},
    422: {"model": ApiError, "description": "Invalid template, student or certificate"},
}


def scope_ids(access: Access, key: str) -> list[UUID] | None:
    """Branch ids where the user holds `key`; None = all branches."""
    ids = access.allowed_branch_ids(key)
    return None if ids is None else sorted(ids)


# ---- verify codes ----


def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def _unb64(value: str) -> bytes:
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


def _signature(certificate_id: UUID) -> bytes:
    secret = get_settings().jwt_secret.get_secret_value().encode()
    key = hmac.new(secret, b"fss-certificate-verify-v1", hashlib.sha256).digest()
    return hmac.new(key, certificate_id.bytes, hashlib.sha256).digest()[:16]


def verify_code(certificate_id: UUID) -> str:
    return f"{_b64(certificate_id.bytes)}.{_b64(_signature(certificate_id))}"


def parse_verify_code(code: str) -> UUID | None:
    """The certificate id of a well-formed, correctly signed code; None if
    tampered or malformed (the caller answers one uniform 'not valid')."""
    parts = code.strip().split(".")
    if len(parts) != 2:
        return None
    try:
        certificate_id = UUID(bytes=_unb64(parts[0]))
        if not hmac.compare_digest(_signature(certificate_id), _unb64(parts[1])):
            return None
    except ValueError:  # bad base64 (binascii.Error) / bad uuid length
        return None
    return certificate_id


def unknown_placeholders(body: str) -> list[str]:
    return sorted({name for name in _PLACEHOLDER_RE.findall(body)} - set(PLACEHOLDERS))


def render_body(body: str, values: dict[str, str]) -> str:
    return _PLACEHOLDER_RE.sub(lambda m: values.get(m.group(1), m.group(0)), body)


# The {date} placeholder is baked into the issued snapshot, so it speaks
# the school's default language at issue time (fee-PDF/push precedent:
# the backend has no reader cookie, and a reprint must match the paper).
# English keeps the exact original shape; Roman month names are the same
# plain spellings Roman-Urdu readers use (web lib/format.ts); Urdu month
# names with Latin digits, like every other date in the app.
_MONTHS = (
    "January February March April May June July August September October November December"
).split()
_MONTHS_UR = "جنوری فروری مارچ اپریل مئی جون جولائی اگست ستمبر اکتوبر نومبر دسمبر".split()


def certificate_date(issued_on: date, locale: str | None) -> str:
    """`05 January 2027` (en/roman) / `5 جنوری 2027` (ur)."""
    if resolve_push_locale(locale) == "ur":
        return f"{issued_on.day} {_MONTHS_UR[issued_on.month - 1]} {issued_on.year}"
    return f"{issued_on.day:02d} {_MONTHS[issued_on.month - 1]} {issued_on.year}"


# ---- schemas ----


class CertificateTemplateIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    kind: Kind
    title: str = Field(min_length=1, max_length=200)
    body: str = Field(min_length=1, max_length=4000)
    orientation: Orientation = "landscape"


class CertificateTemplateOut(CertificateTemplateIn):
    id: UUID
    is_active: bool


class CertificateIssueIn(BaseModel):
    template_id: UUID
    student_id: UUID
    reason: str = Field(default="", max_length=500)  # fills {reason}, e.g. a position
    issued_on: date | None = None  # default: today in the school timezone


class CertificateRevokeIn(BaseModel):
    reason: str = Field(min_length=1, max_length=500)

    @field_validator("reason")
    @classmethod
    def _reason_not_blank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("a reason is required")
        return value.strip()


class IssuedCertificateOut(BaseModel):
    id: UUID
    template_id: UUID
    student_id: UUID
    branch_id: UUID
    branch_name: str
    serial_no: str
    kind: Kind
    title: str
    body: str  # rendered snapshot, exactly as printed
    student_name: str
    admission_no: str
    class_label: str | None
    orientation: Orientation
    issued_on: date
    status: Literal["issued", "revoked"]
    revoked_at: datetime | None
    revoke_reason: str | None
    verify_code: str  # recomputed; print it as the QR / verification text


class IssuedCertificatePage(BaseModel):
    items: list[IssuedCertificateOut]
    total: int
    page: int
    page_size: int


class CertificateStudentPick(BaseModel):
    id: UUID
    name: str
    admission_no: str
    branch_id: UUID
    branch_name: str
    class_label: str | None
    status: str


Page = Annotated[int, Field(ge=1)]
PageSize = Annotated[int, Field(ge=1, le=200)]

CERT_COUNT = "SELECT count(*) FROM issued_certificates c"

CERT_SELECT = (
    "SELECT c.id, c.template_id, c.student_id, c.branch_id, b.name AS branch_name,"
    " c.serial_no, c.kind, c.title, c.body, c.student_name, c.admission_no,"
    " c.class_label, c.orientation, c.issued_on, c.status, c.revoked_at, c.revoke_reason"
    " FROM issued_certificates c JOIN branches b ON b.id = c.branch_id"
)


def certificate_out(row: Any) -> IssuedCertificateOut:
    return IssuedCertificateOut(**row._asdict(), verify_code=verify_code(row.id))


async def certificate_by_id(session: AsyncSession, certificate_id: UUID) -> IssuedCertificateOut | None:
    row = (
        await session.execute(text(CERT_SELECT + " WHERE c.id = :id"), {"id": certificate_id})
    ).first()
    return certificate_out(row) if row is not None else None
