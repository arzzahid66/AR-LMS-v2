import { describe, expect, it } from "vitest";
import { getT } from "@/lib/i18n";
import {
  categoriesForBranch,
  currentPeriod,
  expenseActions,
  expenseBody,
  expenseDecisionSchema,
  expenseSchema,
  groupStructures,
  isPeriod,
  paymentBody,
  paymentReversible,
  paymentSchema,
  payrollErrorKey,
  payrollHref,
  rupeesField,
  rupeesText,
  shiftPeriod,
  structureBody,
  structureSchema,
  type ExpenseCategory,
  type SalaryStructure,
} from "./rules";

const t = getT();
const STAFF = "11111111-1111-4111-8111-111111111111";
const BRANCH = "22222222-2222-4222-8222-222222222222";
const CATEGORY = "33333333-3333-4333-8333-333333333333";

describe("period helpers", () => {
  it("validates YYYY-MM", () => {
    expect(isPeriod("2026-12")).toBe(true);
    expect(isPeriod("2026-13")).toBe(false);
    expect(isPeriod("2026-00")).toBe(false);
    expect(isPeriod("26-12")).toBe(false);
    expect(isPeriod(undefined)).toBe(false);
  });
  it("shifts across years", () => {
    expect(shiftPeriod("2026-12", 1)).toBe("2027-01");
    expect(shiftPeriod("2026-01", -1)).toBe("2025-12");
    expect(shiftPeriod("2026-06", 0)).toBe("2026-06");
  });
  it("current period is Pakistan time", () => {
    // 2026-12-31 20:00 UTC is already 2027-01-01 in Karachi.
    expect(currentPeriod(new Date("2026-12-31T20:00:00Z"))).toBe("2027-01");
    expect(currentPeriod(new Date("2026-12-15T00:00:00Z"))).toBe("2026-12");
  });
});

describe("rupees fields", () => {
  it("parses rupees to paisa and back", () => {
    expect(rupeesField("45000")).toBe(4_500_000);
    expect(rupeesField("45,000.50")).toBe(4_500_050);
    expect(rupeesField("")).toBeNull();
    expect(rupeesField("", { emptyZero: true })).toBe(0);
    expect(rupeesField("-5")).toBeNull();
    expect(rupeesField("abc")).toBeNull();
    expect(rupeesText(4_500_000)).toBe("45000");
    expect(rupeesText(4_500_050)).toBe("45000.50");
    expect(rupeesText(0)).toBe("0");
  });
});

describe("structure form", () => {
  const base = { staff_id: STAFF, effective_month: "2026-12", basic: "45000", allowances: "5000", deductions: "1000", note: "" };
  it("builds the API body in paisa", () => {
    const parsed = structureSchema(t).parse(base);
    expect(structureBody(parsed)).toEqual({
      staff_id: STAFF,
      effective_month: "2026-12",
      basic_minor: 4_500_000,
      allowances_minor: 500_000,
      deductions_minor: 100_000,
      note: null,
    });
  });
  it("empty allowances/deductions count as zero", () => {
    const parsed = structureSchema(t).parse({ ...base, allowances: "", deductions: "" });
    expect(structureBody(parsed).allowances_minor).toBe(0);
    expect(structureBody(parsed).deductions_minor).toBe(0);
  });
  it("refuses deductions above basic plus allowances", () => {
    const result = structureSchema(t).safeParse({ ...base, deductions: "50001" });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues[0]?.path).toEqual(["deductions"]);
  });
  it("refuses a missing staff member or month", () => {
    expect(structureSchema(t).safeParse({ ...base, staff_id: "" }).success).toBe(false);
    expect(structureSchema(t).safeParse({ ...base, effective_month: "2026-13" }).success).toBe(false);
  });
});

describe("payment form", () => {
  const base = { payslip_id: STAFF, amount: "20000", method: "cash", paid_on: "2026-12-27", reference: "", idempotency_key: "" };
  it("builds the API body", () => {
    expect(paymentBody(paymentSchema(t).parse(base))).toEqual({
      amount_minor: 2_000_000,
      method: "cash",
      paid_on: "2026-12-27",
      reference: null,
      idempotency_key: null,
    });
  });
  it("bank payments need a reference, amounts must be positive", () => {
    expect(paymentSchema(t).safeParse({ ...base, method: "bank" }).success).toBe(false);
    expect(paymentSchema(t).safeParse({ ...base, method: "bank", reference: "TXN-1" }).success).toBe(true);
    expect(paymentSchema(t).safeParse({ ...base, amount: "0" }).success).toBe(false);
    expect(paymentSchema(t).safeParse({ ...base, amount: "" }).success).toBe(false);
  });
});

describe("expense forms", () => {
  it("builds the expense body in paisa", () => {
    const parsed = expenseSchema(t).parse({
      branch_id: BRANCH,
      category_id: CATEGORY,
      amount: "1250.50",
      expense_date: "2026-12-20",
      note: "  Paper  ",
    });
    expect(expenseBody(parsed)).toEqual({
      branch_id: BRANCH,
      category_id: CATEGORY,
      amount_minor: 125_050,
      expense_date: "2026-12-20",
      note: "Paper",
    });
  });
  it("reject and cancel need a reason, approve does not", () => {
    const base = { expense_id: STAFF, reason: "" };
    expect(expenseDecisionSchema(t).safeParse({ ...base, decision: "approve" }).success).toBe(true);
    expect(expenseDecisionSchema(t).safeParse({ ...base, decision: "reject" }).success).toBe(false);
    expect(expenseDecisionSchema(t).safeParse({ ...base, decision: "cancel" }).success).toBe(false);
    expect(expenseDecisionSchema(t).safeParse({ ...base, decision: "reject", reason: "No bill" }).success).toBe(true);
  });
});

describe("permission gating", () => {
  it("office entry needs payroll view or manage", () => {
    expect(payrollHref(["payroll.view"])).toBe("/admin/payroll");
    expect(payrollHref(["payroll.manage"])).toBe("/admin/payroll");
    expect(payrollHref(["payroll.approve", "payroll.reverse"])).toBeNull();
    expect(payrollHref(["fees.view"])).toBeNull();
  });
  it("expense buttons follow status and permission", () => {
    const accountant = ["payroll.view", "payroll.manage"];
    const admin = [...accountant, "payroll.approve", "payroll.reverse"];
    expect(expenseActions("pending", accountant)).toEqual({ approve: false, reject: false, cancel: true });
    expect(expenseActions("pending", admin)).toEqual({ approve: true, reject: true, cancel: true });
    expect(expenseActions("approved", accountant)).toEqual({ approve: false, reject: false, cancel: false });
    expect(expenseActions("approved", admin)).toEqual({ approve: false, reject: false, cancel: true });
    expect(expenseActions("rejected", admin)).toEqual({ approve: false, reject: false, cancel: false });
    expect(expenseActions("cancelled", admin)).toEqual({ approve: false, reject: false, cancel: false });
    expect(expenseActions("pending", ["payroll.view"])).toEqual({ approve: false, reject: false, cancel: false });
  });
  it("only a real, not-yet-reversed payment can be reversed", () => {
    expect(paymentReversible({ reverses_payment_id: null, reversed_by_payment_id: null })).toBe(true);
    expect(paymentReversible({ reverses_payment_id: null, reversed_by_payment_id: STAFF })).toBe(false);
    expect(paymentReversible({ reverses_payment_id: STAFF, reversed_by_payment_id: null })).toBe(false);
  });
});

describe("display shaping", () => {
  const structure = (id: string, staffId: string, month: string): SalaryStructure => ({
    id,
    staff_id: staffId,
    staff_name: staffId === STAFF ? "Ayesha Khan" : "Bilal Ahmed",
    employee_no: "E-1",
    branch_id: BRANCH,
    effective_month: month,
    basic_minor: 100,
    allowances_minor: 0,
    deductions_minor: 0,
    net_minor: 100,
    note: null,
    created_at: "2026-12-01T00:00:00Z",
  });
  it("groups structure versions per staff member, API order kept", () => {
    const groups = groupStructures([
      structure("a", STAFF, "2026-12"),
      structure("b", STAFF, "2026-06"),
      structure("c", BRANCH, "2026-12"),
    ]);
    expect(groups).toHaveLength(2);
    expect(groups[0]?.versions.map((v) => v.id)).toEqual(["a", "b"]);
    expect(groups[1]?.staffName).toBe("Bilal Ahmed");
  });
  it("categories for a branch are active whole-school or that branch", () => {
    const cat = (id: string, branchId: string | null, active = true): ExpenseCategory => ({
      id,
      branch_id: branchId,
      name: id,
      is_active: active,
      created_at: "2026-12-01T00:00:00Z",
    });
    const all = [cat("whole", null), cat("mine", BRANCH), cat("other", STAFF), cat("off", null, false)];
    expect(categoriesForBranch(all, BRANCH).map((c) => c.id)).toEqual(["whole", "mine"]);
  });
});

describe("refusal wording", () => {
  it("maps API refusals to plain words", () => {
    expect(payrollErrorKey(409, "payment is more than the payslip balance")).toBe("pr.err.overpay");
    expect(payrollErrorKey(409, "this payment is already reversed")).toBe("pr.err.alreadyReversed");
    expect(payrollErrorKey(409, "a reversal cannot be reversed; pay the amount again instead")).toBe("pr.err.reversalReverse");
    expect(payrollErrorKey(409, "a category with this name already exists here")).toBe("pr.err.duplicateCategory");
    expect(payrollErrorKey(409, "this expense is already approved")).toBe("pr.err.alreadyDecided");
    expect(payrollErrorKey(409, "payroll for this month changed at the same time; run generate again")).toBe("pr.err.concurrent");
    expect(payrollErrorKey(422, "this category is switched off")).toBe("pr.err.categoryOff");
    expect(payrollErrorKey(422, "this category belongs to another branch")).toBe("pr.err.categoryBranch");
    expect(payrollErrorKey(422, "rejecting an expense needs a reason")).toBe("pr.err.rejectReason");
    expect(payrollErrorKey(403, "a category for every branch needs an all-branches manager")).toBe("pr.err.schoolWideCategory");
    expect(payrollErrorKey(403, "cancelling an approved expense needs payroll.reverse")).toBe("pr.err.cancelApproved");
    expect(payrollErrorKey(403, "feature off")).toBe("pr.err.off");
    expect(payrollErrorKey(404, "payslip not found")).toBe("pr.err.gone");
    expect(payrollErrorKey(500, "")).toBe("sch.err.generic");
  });
});
