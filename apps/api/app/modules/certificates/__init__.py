"""certificates module: templates, issuing, verification (Phase 2).

Gated by module `certificates` and feature flag `student_certificates`
(both must be on); permissions certificates.view / certificates.manage
for the office. Issuing renders a wording snapshot with a per-school
serial number; the printed QR holds an HMAC verify code anyone can check
on the school's host (public router), and parents read their own child's
issued certificates through guardian links (parent router). It reads the
core academic tables (branches, classes, sections, students, enrollments)
with SQL and imports nothing from other modules.
"""

from typing import Annotated

from fastapi import APIRouter, Depends

from app.core.flags import require_flag
from app.core.modules import Module
from app.core.rbac import Access, guard
from app.modules.certificates import office, parent, verify
from app.modules.certificates.common import FLAG, VIEW

router = APIRouter(tags=["certificates"], dependencies=[Depends(require_flag(FLAG))])


@router.get("")
async def module_info(_: Annotated[Access, guard(VIEW)]) -> dict[str, str]:
    return {"module": "certificates"}


router.include_router(office.router)

module = Module(key="certificates", router=router)
parent_router = parent.router
verify_router = verify.router
