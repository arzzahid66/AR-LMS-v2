"""A parent's certificates: issued certificates of a linked child.

Mounted by app.main at /api/v1/parent behind module `certificates` and
flag `parent_portal`; the `student_certificates` flag is required here
too. The child is decided by guardian links (MyChild), re-read on every
request. Revoked certificates are hidden from parents (the office list
and public verification still show the revocation).
"""

from fastapi import APIRouter, Depends, Response
from sqlalchemy import text

from app.core.flags import require_flag
from app.core.parents import MyChild, no_store
from app.core.tenancy import CurrentTenantDB
from app.modules.certificates.common import (
    CERT_SELECT,
    FLAG,
    IssuedCertificateOut,
    certificate_out,
)

router = APIRouter(tags=["parent: certificates"], dependencies=[Depends(require_flag(FLAG))])


@router.get("/children/{student_id}/certificates", operation_id="listChildCertificates")
async def list_child_certificates(
    student_id: MyChild, db: CurrentTenantDB, response: Response
) -> list[IssuedCertificateOut]:
    no_store(response)
    rows = (
        await db.session.execute(
            text(
                CERT_SELECT + " WHERE c.student_id = :stu AND c.status = 'issued'"
                " ORDER BY c.issued_on DESC, c.serial_no DESC"
            ),
            {"stu": student_id},
        )
    ).all()
    return [certificate_out(r) for r in rows]
