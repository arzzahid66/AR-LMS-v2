"""shop module: school shop POS + inventory (Phase 3).

Gated by module `shop` and feature flag `school_shop` (both must be on;
pilot-first). Branch-scoped products, insert-only stock movements (stock is
their sum), POS sales with snapshotted prices and per-school receipt
numbers, and reverse-only corrections with a reason. Money is bigint paisa.
Permissions shop.view / shop.manage / shop.reverse (reverse is not in the
accountant's defaults). It reads the core branch table with SQL and imports
nothing from other modules.
"""

from typing import Annotated

from fastapi import APIRouter, Depends

from app.core.flags import require_flag
from app.core.modules import Module
from app.core.rbac import Access, guard
from app.modules.shop import office
from app.modules.shop.common import FLAG

router = APIRouter(tags=["shop"], dependencies=[Depends(require_flag(FLAG))])


@router.get("")
async def module_info(_: Annotated[Access, guard("shop.view")]) -> dict[str, str]:
    return {"module": "shop"}


router.include_router(office.router)

module = Module(key="shop", router=router)
