"""idcards module: ID cards + QR gate attendance (Phase 2).

Gated by module `idcards` and feature flag `id_cards_qr` (both must be on);
permissions idcards.view / idcards.manage for the office, idcards.scan for
gate staff. Cards carry an HMAC-signed opaque token (hash only stored);
scans write the shared student/staff attendance tables and queue parent
alerts on the shared alerts table. It reads the core academic tables
(branches, classes, sections, students, enrollments, staff) with SQL and
imports nothing from other modules.
"""

from typing import Annotated

from fastapi import APIRouter, Depends

from app.core.flags import require_flag
from app.core.modules import Module
from app.core.rbac import Access, guard
from app.modules.idcards import cards, scan
from app.modules.idcards.common import FLAG, VIEW

router = APIRouter(tags=["idcards"], dependencies=[Depends(require_flag(FLAG))])


@router.get("")
async def module_info(_: Annotated[Access, guard(VIEW)]) -> dict[str, str]:
    return {"module": "idcards"}


router.include_router(cards.router)
router.include_router(scan.router)

module = Module(key="idcards", router=router)
