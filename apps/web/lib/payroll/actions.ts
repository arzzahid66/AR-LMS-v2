"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { AuthFormState } from "@/lib/auth/form-state";
import { fieldErrors } from "@/lib/auth/schemas";
import {
  categorySchema,
  categoryToggleSchema,
  expenseBody,
  expenseDecisionSchema,
  expenseSchema,
  generateSchema,
  paymentBody,
  paymentSchema,
  payrollErrorKey,
  reverseSchema,
  structureBody,
  structureSchema,
} from "@/lib/payroll/rules";
import { isForwardedAction, isPlatformRequest } from "@/lib/platform/request";
import { errorDetail, scall } from "@/lib/school/api";
import { writeSignal } from "@/lib/school/write";
import { isApiMode } from "@/lib/tenant";
import { getServerT } from "@/lib/i18n-server";

// Salary & expense writes (API mode). The API checks the module, the flag,
// permissions, branch scope and every money rule; these actions only shape
// the form and translate refusals into plain words.

const field = (form: FormData, name: string) => String(form.get(name) ?? "");

async function guard(): Promise<void> {
  if (!isApiMode() || (await isPlatformRequest()) || (await isForwardedAction())) redirect("/login");
}

function revalidatePayroll(payslipId?: string) {
  const paths = ["/admin/payroll", "/admin/my-payslips", "/teacher/payslips", "/home"];
  if (payslipId) {
    paths.push(
      `/admin/payroll/payslips/${payslipId}`,
      `/admin/my-payslips/${payslipId}`,
      `/teacher/payslips/${payslipId}`,
    );
  }
  for (const path of paths) revalidatePath(path);
}

type WriteResult = { kind: string };

/** Shared ending: saved, lost answer, or the API's refusal in plain words. */
async function finish(
  result: WriteResult,
  status: number,
  detail: string,
  values?: Record<string, string>,
  notice?: string,
): Promise<AuthFormState> {
  const t = await getServerT();
  if (result.kind === "ok") return { done: true, values, data: notice ? { notice } : undefined };
  if (status === 0 || status >= 500) return { error: t("pr.err.lost"), values };
  return { error: t(payrollErrorKey(status, detail)), values };
}

/** Add a salary structure version for one staff member. */
export async function saveStructure(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const t = await getServerT();
  const values = {
    staff_id: field(form, "staff_id"),
    effective_month: field(form, "effective_month"),
    basic: field(form, "basic"),
    allowances: field(form, "allowances"),
    deductions: field(form, "deductions"),
    note: field(form, "note"),
  };
  const parsed = structureSchema(t).safeParse(values);
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values };
  let status = 0;
  let detail = "";
  const result = await scall(async (client) => {
    const res = await client.POST("/api/v1/payroll/structures", {
      body: structureBody(parsed.data),
      signal: writeSignal(),
    });
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  revalidatePayroll();
  return await finish(result, status, detail, values, t("pr.structureSaved"));
}

/** Generate (or re-generate) one month's payslips; the counts come back as a notice. */
export async function generatePayslips(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const t = await getServerT();
  const values = { period: field(form, "period"), branch_id: field(form, "branch_id") };
  const parsed = generateSchema(t).safeParse(values);
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values };
  let status = 0;
  let detail = "";
  let notice: string | undefined;
  const result = await scall(async (client) => {
    const res = await client.POST("/api/v1/payroll/payslips/generate", {
      body: { period: parsed.data.period, branch_id: parsed.data.branch_id || null },
      signal: writeSignal(),
    });
    status = res.response.status;
    detail = errorDetail(res.error);
    if (res.data) {
      notice = t("pr.generated", {
        created: String(res.data.created),
        regenerated: String(res.data.regenerated),
        unchanged: String(res.data.unchanged),
        skipped: String(res.data.skipped_paid),
      });
    }
    return res;
  });
  revalidatePayroll();
  return await finish(result, status, detail, values, notice);
}

/** Record a (possibly partial) salary payment against one payslip. */
export async function recordPayment(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const t = await getServerT();
  const values = {
    payslip_id: field(form, "payslip_id"),
    amount: field(form, "amount"),
    method: field(form, "method"),
    paid_on: field(form, "paid_on"),
    reference: field(form, "reference"),
    idempotency_key: field(form, "idempotency_key"),
  };
  const parsed = paymentSchema(t).safeParse(values);
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values };
  let status = 0;
  let detail = "";
  const result = await scall(async (client) => {
    const res = await client.POST("/api/v1/payroll/payslips/{payslip_id}/payments", {
      params: { path: { payslip_id: parsed.data.payslip_id } },
      body: paymentBody(parsed.data),
      signal: writeSignal(),
    });
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  revalidatePayroll(parsed.data.payslip_id);
  return await finish(result, status, detail, values, t("pr.paymentSaved"));
}

/** Reverse one salary payment (payroll.reverse + reason; insert-only ledger). */
export async function reversePayment(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const t = await getServerT();
  const values = {
    payment_id: field(form, "payment_id"),
    payslip_id: field(form, "payslip_id"),
    reason: field(form, "reason"),
  };
  const parsed = reverseSchema(t).safeParse(values);
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values };
  let status = 0;
  let detail = "";
  const result = await scall(async (client) => {
    const res = await client.POST("/api/v1/payroll/payments/{payment_id}/reverse", {
      params: { path: { payment_id: parsed.data.payment_id } },
      body: { reason: parsed.data.reason },
      signal: writeSignal(),
    });
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  revalidatePayroll(values.payslip_id || undefined);
  return await finish(result, status, detail, values, t("pr.expenseDone"));
}

/** Add an expense category (whole school when no branch is chosen). */
export async function saveCategory(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const t = await getServerT();
  const values = { name: field(form, "name"), branch_id: field(form, "branch_id") };
  const parsed = categorySchema(t).safeParse(values);
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values };
  let status = 0;
  let detail = "";
  const result = await scall(async (client) => {
    const res = await client.POST("/api/v1/payroll/expense-categories", {
      body: { name: parsed.data.name, branch_id: parsed.data.branch_id || null },
      signal: writeSignal(),
    });
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  revalidatePayroll();
  return await finish(result, status, detail, values, t("pr.categorySaved"));
}

/** Switch a category on or off. */
export async function toggleCategory(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const t = await getServerT();
  const values = { category_id: field(form, "category_id"), is_active: field(form, "is_active") };
  const parsed = categoryToggleSchema(t).safeParse(values);
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values };
  let status = 0;
  let detail = "";
  const result = await scall(async (client) => {
    const res = await client.PATCH("/api/v1/payroll/expense-categories/{category_id}", {
      params: { path: { category_id: parsed.data.category_id } },
      body: { is_active: parsed.data.is_active === "1" },
      signal: writeSignal(),
    });
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  revalidatePayroll();
  return await finish(result, status, detail, values, t("pr.expenseDone"));
}

/** Record an expense (starts pending approval). */
export async function saveExpense(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const t = await getServerT();
  const values = {
    branch_id: field(form, "branch_id"),
    category_id: field(form, "category_id"),
    amount: field(form, "amount"),
    expense_date: field(form, "expense_date"),
    note: field(form, "note"),
  };
  const parsed = expenseSchema(t).safeParse(values);
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values };
  let status = 0;
  let detail = "";
  const result = await scall(async (client) => {
    const res = await client.POST("/api/v1/payroll/expenses", {
      body: expenseBody(parsed.data),
      signal: writeSignal(),
    });
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  revalidatePayroll();
  return await finish(result, status, detail, values, t("pr.expenseSaved"));
}

/** Approve, reject or cancel one expense (permission checked by the API). */
export async function decideExpense(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const t = await getServerT();
  const values = {
    expense_id: field(form, "expense_id"),
    decision: field(form, "decision"),
    reason: field(form, "reason"),
  };
  const parsed = expenseDecisionSchema(t).safeParse(values);
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values };
  const reason = parsed.data.reason?.trim() ? parsed.data.reason.trim() : null;
  let status = 0;
  let detail = "";
  const result = await scall(async (client) => {
    const path = { expense_id: parsed.data.expense_id };
    const res =
      parsed.data.decision === "approve"
        ? await client.POST("/api/v1/payroll/expenses/{expense_id}/approve", {
            params: { path },
            body: { reason },
            signal: writeSignal(),
          })
        : parsed.data.decision === "reject"
          ? await client.POST("/api/v1/payroll/expenses/{expense_id}/reject", {
              params: { path },
              body: { reason },
              signal: writeSignal(),
            })
          : await client.POST("/api/v1/payroll/expenses/{expense_id}/cancel", {
              params: { path },
              body: { reason: reason ?? "" },
              signal: writeSignal(),
            });
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  revalidatePayroll();
  return await finish(result, status, detail, values, t("pr.expenseDone"));
}
