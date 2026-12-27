// Salaries & expenses: the pure rules (no Next.js imports) — form shapes and
// their translation into API bodies, month helpers, display shaping, refusal
// wording, and which actions a permission set may see. Money is whole paisa
// everywhere (RULES R4.1); forms take rupees and convert with lib/money.
import { z } from "zod";
import type { components } from "@fss/api-client";
import type { Translate } from "@/lib/i18n";
import { parseRupees } from "@/lib/money";
import type { MessageKey } from "@/messages/en";

type S = components["schemas"];
export type SalaryStructure = S["SalaryStructure"];
export type Payslip = S["Payslip"];
export type PayslipDetail = S["PayslipDetail"];
export type SalaryPayment = S["SalaryPayment"];
export type ExpenseCategory = S["ExpenseCategory"];
export type Expense = S["Expense"];
export type PayrollSummary = S["PayrollSummary"];
export type GenerateResult = S["GenerateResult"];

export const NAME_MAX = 100;
export const NOTE_MAX = 500;
/** The API's paisa ceiling (Rs 1 billion); parseRupees caps far below it. */
export const MAX_MINOR = 100_000_000_000;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const uuidParam = (value: string | undefined): string | undefined =>
  value && UUID_RE.test(value) ? value : undefined;

const PERIOD_RE = /^(19|20|21)[0-9]{2}-(0[1-9]|1[0-2])$/; // matches the API's Period
export const isPeriod = (value: string | undefined): value is string =>
  value !== undefined && PERIOD_RE.test(value);

/** This month in Pakistan time, `YYYY-MM` (the office page's default). */
export function currentPeriod(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(now);
  const year = parts.find((p) => p.type === "year")?.value ?? "2026";
  const month = parts.find((p) => p.type === "month")?.value ?? "01";
  return `${year}-${month}`;
}

/** Today in Pakistan time, `YYYY-MM-DD` (payment/expense date defaults). */
export function todayPk(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/** `2026-12` + 1 -> `2027-01`; -1 -> `2026-11`. */
export function shiftPeriod(period: string, by: number): string {
  const total = Number(period.slice(0, 4)) * 12 + (Number(period.slice(5, 7)) - 1) + by;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  return `${year}-${String(month).padStart(2, "0")}`;
}

/** Rupees as typed -> paisa, or null. Empty counts as Rs 0 only where allowed. */
export function rupeesField(text: string, { emptyZero = false } = {}): number | null {
  if (text.trim() === "") return emptyZero ? 0 : null;
  const minor = parseRupees(text);
  return minor !== null && minor <= MAX_MINOR ? minor : null;
}

/** Paisa -> the rupees text a form field starts with (`45000`, `45000.50`). */
export function rupeesText(minor: number): string {
  const rupees = Math.trunc(minor / 100);
  const paisa = Math.abs(minor % 100);
  return paisa === 0 ? String(rupees) : `${rupees}.${String(paisa).padStart(2, "0")}`;
}

const amountField = (t: Translate, emptyZero = false) =>
  z.string().refine((v) => rupeesField(v, { emptyZero }) !== null, t("pr.err.amount"));
const positiveAmountField = (t: Translate) =>
  z
    .string()
    .refine((v) => rupeesField(v) !== null, t("pr.err.amount"))
    .refine((v) => (rupeesField(v) ?? 0) > 0, t("pr.err.amountPositive"));
const optionalNote = (t: Translate) =>
  z
    .string()
    .trim()
    .max(NOTE_MAX, t("pr.err.reason"))
    .refine((v) => !v.includes("\0"), t("pr.err.reason"))
    .optional();
const reasonField = (t: Translate) =>
  z
    .string()
    .trim()
    .min(1, t("pr.err.reason"))
    .max(NOTE_MAX, t("pr.err.reason"))
    .refine((v) => !v.includes("\0"), t("pr.err.reason"));
const dateField = (t: Translate) =>
  z.string().refine((v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)), t("pr.err.date"));

/** Add a salary structure, or a new version of one (the API only ever inserts). */
export function structureSchema(t: Translate) {
  return z
    .object({
      staff_id: z.string().refine((v) => UUID_RE.test(v), t("pr.err.staff")),
      effective_month: z.string().refine((v) => isPeriod(v), t("pr.err.month")),
      basic: amountField(t),
      allowances: amountField(t, true),
      deductions: amountField(t, true),
      note: optionalNote(t),
    })
    .superRefine((v, ctx) => {
      const basic = rupeesField(v.basic) ?? 0;
      const allowances = rupeesField(v.allowances, { emptyZero: true }) ?? 0;
      const deductions = rupeesField(v.deductions, { emptyZero: true }) ?? 0;
      if (deductions > basic + allowances) {
        ctx.addIssue({ code: "custom", path: ["deductions"], message: t("pr.err.deductions") });
      }
    });
}
export type StructureForm = z.infer<ReturnType<typeof structureSchema>>;
export function structureBody(v: StructureForm): S["SalaryStructureCreate"] {
  return {
    staff_id: v.staff_id,
    effective_month: v.effective_month,
    basic_minor: rupeesField(v.basic) ?? 0,
    allowances_minor: rupeesField(v.allowances, { emptyZero: true }) ?? 0,
    deductions_minor: rupeesField(v.deductions, { emptyZero: true }) ?? 0,
    note: v.note?.trim() ? v.note.trim() : null,
  };
}

/** Generate one month's payslips (optionally one branch). */
export function generateSchema(t: Translate) {
  return z.object({
    period: z.string().refine((v) => isPeriod(v), t("pr.err.month")),
    branch_id: z.string().refine((v) => v === "" || UUID_RE.test(v), t("pr.err.branch")),
  });
}
export type GenerateForm = z.infer<ReturnType<typeof generateSchema>>;

/** Record a salary payment. The idempotency key is made once per form. */
export function paymentSchema(t: Translate) {
  return z
    .object({
      payslip_id: z.string().refine((v) => UUID_RE.test(v), t("pr.err.gone")),
      amount: positiveAmountField(t),
      method: z.enum(["cash", "bank"], { message: t("pr.err.method") }),
      paid_on: dateField(t),
      reference: z
        .string()
        .trim()
        .max(200, t("pr.err.reference"))
        .refine((v) => !v.includes("\0"), t("pr.err.reference"))
        .optional(),
      idempotency_key: z.string().refine((v) => v === "" || UUID_RE.test(v), t("pr.err.invalid")),
    })
    .superRefine((v, ctx) => {
      if (v.method === "bank" && !(v.reference ?? "").trim()) {
        ctx.addIssue({ code: "custom", path: ["reference"], message: t("pr.err.reference") });
      }
    });
}
export type PaymentForm = z.infer<ReturnType<typeof paymentSchema>>;
export function paymentBody(v: PaymentForm): S["SalaryPaymentCreate"] {
  return {
    amount_minor: rupeesField(v.amount) ?? 0,
    method: v.method,
    paid_on: v.paid_on,
    reference: v.reference?.trim() ? v.reference.trim() : null,
    idempotency_key: v.idempotency_key || null,
  };
}

/** Reverse one salary payment, with the reason the ledger keeps. */
export function reverseSchema(t: Translate) {
  return z.object({
    payment_id: z.string().refine((v) => UUID_RE.test(v), t("pr.err.gone")),
    reason: reasonField(t),
  });
}
export type ReverseForm = z.infer<ReturnType<typeof reverseSchema>>;

/** Add an expense category: whole school (branch empty) or one branch. */
export function categorySchema(t: Translate) {
  return z.object({
    name: z
      .string()
      .trim()
      .min(1, t("pr.err.categoryName"))
      .max(NAME_MAX, t("pr.err.categoryName"))
      .refine((v) => !v.includes("\0"), t("pr.err.categoryName")),
    branch_id: z.string().refine((v) => v === "" || UUID_RE.test(v), t("pr.err.branch")),
  });
}
export type CategoryForm = z.infer<ReturnType<typeof categorySchema>>;

/** Switch a category on/off (never deleted: old expenses keep their heading). */
export function categoryToggleSchema(t: Translate) {
  return z.object({
    category_id: z.string().refine((v) => UUID_RE.test(v), t("pr.err.gone")),
    is_active: z.enum(["1", "0"], { message: t("pr.err.invalid") }),
  });
}

/** Record an expense. It starts pending; only approval counts it in the P&L. */
export function expenseSchema(t: Translate) {
  return z.object({
    branch_id: z.string().refine((v) => UUID_RE.test(v), t("pr.err.branch")),
    category_id: z.string().refine((v) => UUID_RE.test(v), t("pr.err.category")),
    amount: positiveAmountField(t),
    expense_date: dateField(t),
    note: optionalNote(t),
  });
}
export type ExpenseForm = z.infer<ReturnType<typeof expenseSchema>>;
export function expenseBody(v: ExpenseForm): S["ExpenseCreate"] {
  return {
    branch_id: v.branch_id,
    category_id: v.category_id,
    amount_minor: rupeesField(v.amount) ?? 0,
    expense_date: v.expense_date,
    note: v.note?.trim() ? v.note.trim() : null,
  };
}

/** Approve / reject / cancel one expense. Reject and cancel need a reason. */
export function expenseDecisionSchema(t: Translate) {
  return z
    .object({
      expense_id: z.string().refine((v) => UUID_RE.test(v), t("pr.err.gone")),
      decision: z.enum(["approve", "reject", "cancel"], { message: t("pr.err.invalid") }),
      reason: optionalNote(t),
    })
    .superRefine((v, ctx) => {
      if (v.decision !== "approve" && !(v.reason ?? "").trim()) {
        ctx.addIssue({ code: "custom", path: ["reason"], message: t("pr.err.reason") });
      }
    });
}
export type ExpenseDecisionForm = z.infer<ReturnType<typeof expenseDecisionSchema>>;

/** The API's refusal in plain words. */
export function payrollErrorKey(status: number, detail: string): MessageKey {
  if (status === 409) {
    if (detail.includes("more than the payslip balance")) return "pr.err.overpay";
    if (detail.includes("already reversed")) return "pr.err.alreadyReversed";
    if (detail.includes("reversal cannot be reversed")) return "pr.err.reversalReverse";
    if (detail.includes("category with this name")) return "pr.err.duplicateCategory";
    if (detail.includes("already pending") || detail.includes("already approved") || detail.includes("already rejected") || detail.includes("already cancelled"))
      return "pr.err.alreadyDecided";
    if (detail.includes("changed at the same time")) return "pr.err.concurrent";
    if (detail.includes("already recorded") || detail.includes("already used")) return "pr.err.invalid";
    return "pr.err.invalid";
  }
  if (status === 422) {
    if (detail.includes("switched off")) return "pr.err.categoryOff";
    if (detail.includes("another branch")) return "pr.err.categoryBranch";
    if (detail.includes("rejecting")) return "pr.err.rejectReason";
    if (detail.includes("bank payment")) return "pr.err.reference";
    if (detail.includes("deductions")) return "pr.err.deductions";
    return "pr.err.invalid";
  }
  if (status === 403) {
    if (detail.includes("every branch")) return "pr.err.schoolWideCategory";
    if (detail.includes("payroll.reverse")) return "pr.err.cancelApproved";
    return "pr.err.off";
  }
  if (status === 404) return "pr.err.gone";
  return "sch.err.generic";
}

export const canViewPayroll = (permissions: readonly string[]) => permissions.includes("payroll.view");
export const canManagePayroll = (permissions: readonly string[]) => permissions.includes("payroll.manage");
export const canApproveExpenses = (permissions: readonly string[]) => permissions.includes("payroll.approve");
export const canReversePayroll = (permissions: readonly string[]) => permissions.includes("payroll.reverse");

/** Where the salaries menu entry leads in the office area. Null = no entry
 *  (own payslips are reached from Home / the teacher menu instead). */
export function payrollHref(permissions: readonly string[]): string | null {
  return canViewPayroll(permissions) || canManagePayroll(permissions) ? "/admin/payroll" : null;
}

export type ExpenseActions = { approve: boolean; reject: boolean; cancel: boolean };

/** Which expense buttons to show: approve/reject need payroll.approve while
 *  pending; cancelling a pending expense needs manage, an approved one needs
 *  payroll.reverse. The API re-checks branch scope for every one. */
export function expenseActions(status: string, permissions: readonly string[]): ExpenseActions {
  return {
    approve: status === "pending" && canApproveExpenses(permissions),
    reject: status === "pending" && canApproveExpenses(permissions),
    cancel:
      (status === "pending" && canManagePayroll(permissions)) ||
      (status === "approved" && canReversePayroll(permissions)),
  };
}

/** A payment can be reversed while it is a real payment not yet reversed. */
export const paymentReversible = (payment: Pick<SalaryPayment, "reverses_payment_id" | "reversed_by_payment_id">) =>
  payment.reverses_payment_id === null && payment.reversed_by_payment_id === null;

export const payslipStatusKey = (status: string): MessageKey =>
  status === "paid"
    ? "pr.status.paid"
    : status === "partial"
      ? "pr.status.partial"
      : status === "void"
        ? "pr.status.void"
        : "pr.status.unpaid";

export const expenseStatusKey = (status: string): MessageKey =>
  status === "approved"
    ? "pr.status.approved"
    : status === "rejected"
      ? "pr.status.rejected"
      : status === "cancelled"
        ? "pr.status.cancelled"
        : "pr.status.pending";

/** Structures grouped per staff member, latest version first (API order kept). */
export function groupStructures(
  structures: readonly SalaryStructure[],
): { staffId: string; staffName: string; employeeNo: string; versions: SalaryStructure[] }[] {
  const groups = new Map<string, { staffId: string; staffName: string; employeeNo: string; versions: SalaryStructure[] }>();
  for (const s of structures) {
    const group = groups.get(s.staff_id) ?? {
      staffId: s.staff_id,
      staffName: s.staff_name,
      employeeNo: s.employee_no,
      versions: [],
    };
    group.versions.push(s);
    groups.set(s.staff_id, group);
  }
  return [...groups.values()];
}

/** Categories usable for one branch's new expense: active, whole-school or that branch. */
export function categoriesForBranch(categories: readonly ExpenseCategory[], branchId: string): ExpenseCategory[] {
  return categories.filter((c) => c.is_active && (c.branch_id === null || c.branch_id === branchId));
}
