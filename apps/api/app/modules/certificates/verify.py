"""Public certificate verification: scan the printed QR, no login.

Mounted by app.main at /api/v1/certificates behind the public module +
flag guards, on the school's own host (tenant from the host, RLS does
the isolation). The code is an HMAC of the certificate id, so a forged
or other-school code answers the same uniform "not valid" as a missing
one. The answer carries only what is printed on the paper. Failed
attempts are rate-limited per school + visitor address.
"""

from datetime import date
from typing import Literal

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import text

from app.core.ratelimit import FixedWindowLimiter
from app.core.tenancy import PublicTenantDB, client_ip
from app.modules.certificates.common import Kind, parse_verify_code

router = APIRouter(tags=["certificates: verify"])

# 30 failed codes / 5 min per school + visitor: a brake on guessing and
# flooding, never hit by a person checking a real certificate.
_failures = FixedWindowLimiter(limit=30, window_seconds=300)


class CertificateVerifyIn(BaseModel):
    code: str = Field(min_length=1, max_length=200)


class CertificateVerifyOut(BaseModel):
    valid: bool
    status: Literal["issued", "revoked", "not_found"]
    school_name: str | None = None
    kind: Kind | None = None
    title: str | None = None
    student_name: str | None = None
    serial_no: str | None = None
    issued_on: date | None = None


@router.post("/verify", operation_id="certificatesVerify")
async def verify_certificate(
    body: CertificateVerifyIn, request: Request, db: PublicTenantDB, response: Response
) -> CertificateVerifyOut:
    response.headers["Cache-Control"] = "no-store"
    key = f"{db.tenant_id}:{client_ip(request)}"
    if not _failures.check(key):
        raise HTTPException(
            status_code=429,
            detail="too many checks; wait a few minutes and try again",
            headers={"Retry-After": "300"},
        )
    certificate_id = parse_verify_code(body.code)
    row = None
    if certificate_id is not None:
        row = (
            await db.session.execute(
                text(
                    "SELECT c.status, c.kind, c.title, c.student_name, c.serial_no, c.issued_on,"
                    " (SELECT name FROM tenants WHERE id = :tenant) AS school_name"
                    " FROM issued_certificates c WHERE c.id = :id"
                ),
                {"id": certificate_id, "tenant": db.tenant_id},
            )
        ).first()
    if row is None:  # forged, malformed or another school's code: one answer
        _failures.record(key)
        return CertificateVerifyOut(valid=False, status="not_found")
    return CertificateVerifyOut(
        valid=row.status == "issued",
        status=row.status,
        school_name=row.school_name,
        kind=row.kind,
        title=row.title,
        student_name=row.student_name,
        serial_no=row.serial_no,
        issued_on=row.issued_on,
    )
