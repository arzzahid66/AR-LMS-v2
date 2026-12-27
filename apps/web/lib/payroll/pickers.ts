import "server-only";
import type { Me } from "@/lib/auth/api";
import { scall, signal } from "@/lib/school/api";
import { can } from "@/lib/school/permissions";

export type PayrollBranchChoice = { id: string; name: string };
export type PayrollStaffChoice = { id: string; name: string; employeeNo: string; branchId: string };

export type PayrollPickers = {
  /** Branches this login may target (payroll.manage scope). */
  branches: PayrollBranchChoice[];
  /** Active staff for the structure form (payroll.manage scope). */
  staff: PayrollStaffChoice[];
  /** True with an all-branches manage grant, so a whole-school expense
   *  category is offered. The API re-checks the grant itself. */
  schoolWide: boolean;
};

/**
 * Branch/staff choices from the payroll-scoped picker endpoint (security
 * review): the default accountant holds neither `branches.view` nor
 * `staff.view`, and seeding `staff.view` would also open staff attendance
 * and private leave reasons — so the API serves names/employee numbers in
 * manage scope only, and a first structure/expense works for the accountant.
 */
export async function loadPayrollPickers(me: Me): Promise<PayrollPickers> {
  if (!can(me.permissions, "payroll.manage")) return { branches: [], staff: [], schoolWide: false };
  const result = await scall((c) => c.GET("/api/v1/payroll/pickers", { cache: "no-store", signal: signal() }));
  if (result.kind !== "ok") return { branches: [], staff: [], schoolWide: false };
  return {
    branches: result.data.branches.map((b) => ({ id: b.id, name: b.name })),
    staff: result.data.staff
      .map((x) => ({ id: x.id, name: x.name, employeeNo: x.employee_no, branchId: x.branch_id }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    schoolWide: result.data.school_wide,
  };
}
