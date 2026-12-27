"""payroll module: salaries & expenses (Phase 2).

Gated by module `payroll` and feature flag `salaries_expenses` (both must be
on); permissions payroll.view / payroll.manage / payroll.approve /
payroll.reverse for the office, linked-staff reads for own payslips. It reads
the core staff/branch tables (and, for the P&L income line only, the fees
payment tables read-only like the dashboard) with SQL and imports nothing
from other modules.
"""

from typing import Annotated

from fastapi import APIRouter, Depends

from app.core.flags import require_flag
from app.core.modules import Module
from app.core.rbac import Access, guard
from app.modules.payroll import expenses, office
from app.modules.payroll.common import FLAG

router = APIRouter(tags=["payroll"], dependencies=[Depends(require_flag(FLAG))])


@router.get("")
async def module_info(_: Annotated[Access, guard("payroll.view")]) -> dict[str, str]:
    return {"module": "payroll"}


router.include_router(office.router)
router.include_router(expenses.router)

module = Module(key="payroll", router=router)
