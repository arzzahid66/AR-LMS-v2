"use client";

import { useT } from "@/components/locale-provider";
import { useMemo, useState } from "react";
import { FormAlert, useAuthForm } from "@/components/auth/form-bits";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { FormField, fieldAria } from "@/components/ui/form-field";
import { formatRupees } from "@/lib/money";
import {
  decideExpense,
  generatePayslips,
  recordPayment,
  reversePayment,
  saveCategory,
  saveExpense,
  saveStructure,
} from "@/lib/payroll/actions";
import type { PayrollBranchChoice, PayrollStaffChoice } from "@/lib/payroll/pickers";
import {
  categoriesForBranch,
  categorySchema,
  expenseDecisionSchema,
  expenseSchema,
  generateSchema,
  NAME_MAX,
  NOTE_MAX,
  paymentSchema,
  reverseSchema,
  rupeesField,
  rupeesText,
  structureSchema,
  todayPk,
  type ExpenseCategory,
  type SalaryStructure,
} from "@/lib/payroll/rules";
import { cn } from "@/lib/utils";

function Notice({ message }: { message?: string }) {
  if (!message) return null;
  return (
    <p role="status" className="rounded-md bg-success px-3 py-2 text-sm font-medium text-success-foreground">
      {message}
    </p>
  );
}

const moneyInput = {
  type: "text",
  inputMode: "decimal" as const,
  autoComplete: "off",
  dir: "ltr" as const,
};

/** Add a salary structure, or a new version pre-filled from the latest one. */
export function StructureForm({
  idPrefix,
  staff,
  period,
  initial,
  fixedStaff,
}: {
  idPrefix: string;
  staff: PayrollStaffChoice[];
  period: string;
  initial?: SalaryStructure;
  /** New-version form for one staff member: the picker is locked to them. */
  fixedStaff?: PayrollStaffChoice;
}) {
  const t = useT();
  const schema = useMemo(() => structureSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(saveStructure, schema);
  const [staffId, setStaffId] = useState(fixedStaff?.id ?? initial?.staff_id ?? "");
  const [month, setMonth] = useState(period);
  const [basic, setBasic] = useState(initial ? rupeesText(initial.basic_minor) : "");
  const [allowances, setAllowances] = useState(initial ? rupeesText(initial.allowances_minor) : "");
  const [deductions, setDeductions] = useState(initial ? rupeesText(initial.deductions_minor) : "");
  const [note, setNote] = useState("");
  const id = (field: string) => `${idPrefix}-${field}`;
  const net =
    (rupeesField(basic) ?? 0) +
    (rupeesField(allowances, { emptyZero: true }) ?? 0) -
    (rupeesField(deductions, { emptyZero: true }) ?? 0);

  return (
    <form action={formAction} onSubmit={onSubmit} noValidate className="flex flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField id={id("staff")} label={t("pr.staff")} error={errors.staff_id}>
          <select
            name="staff_id"
            value={staffId}
            onChange={(e) => setStaffId(e.target.value)}
            disabled={Boolean(fixedStaff)}
            className={fieldClass}
            {...fieldAria(id("staff"), errors.staff_id)}
          >
            <option value="">{t("pr.staffPick")}</option>
            {staff.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} · {s.employeeNo}
              </option>
            ))}
          </select>
          {fixedStaff ? <input type="hidden" name="staff_id" value={fixedStaff.id} /> : null}
        </FormField>
        <FormField id={id("month")} label={t("pr.effectiveMonth")} error={errors.effective_month}>
          <input
            name="effective_month"
            type="month"
            value={month}
            onChange={(e) => setMonth(e.target.value)}
            className={fieldClass}
            {...fieldAria(id("month"), errors.effective_month)}
          />
        </FormField>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <FormField id={id("basic")} label={t("pr.basic")} error={errors.basic}>
          <input name="basic" {...moneyInput} value={basic} onChange={(e) => setBasic(e.target.value)} className={fieldClass} {...fieldAria(id("basic"), errors.basic)} />
        </FormField>
        <FormField id={id("allowances")} label={t("pr.allowances")} error={errors.allowances}>
          <input name="allowances" {...moneyInput} value={allowances} onChange={(e) => setAllowances(e.target.value)} className={fieldClass} {...fieldAria(id("allowances"), errors.allowances)} />
        </FormField>
        <FormField id={id("deductions")} label={t("pr.deductions")} error={errors.deductions}>
          <input name="deductions" {...moneyInput} value={deductions} onChange={(e) => setDeductions(e.target.value)} className={fieldClass} {...fieldAria(id("deductions"), errors.deductions)} />
        </FormField>
      </div>
      <p className="text-sm text-muted-foreground">
        {t("pr.netSalary")}:{" "}
        <span className={cn("font-bold tabular-nums", net < 0 ? "text-danger-foreground" : "text-foreground")}>
          {formatRupees(net)}
        </span>
      </p>
      <FormField id={id("note")} label={t("pr.note")} error={errors.note}>
        <input name="note" dir="auto" maxLength={NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value)} className={fieldClass} {...fieldAria(id("note"), errors.note)} />
      </FormField>
      <FormAlert message={formError} />
      <Notice message={state.done ? state.data?.notice : undefined} />
      <Button type="submit" disabled={pending} className="self-start px-6">
        {pending ? t("sch.saving") : t("pr.saveStructure")}
      </Button>
    </form>
  );
}

/** Generate one month's payslips from the structures (safe to re-run). */
export function GenerateForm({ period, branchId }: { period: string; branchId?: string }) {
  const t = useT();
  const schema = useMemo(() => generateSchema(t), [t]);
  const { state, formAction, pending, onSubmit, formError } = useAuthForm(generatePayslips, schema);
  return (
    <form action={formAction} onSubmit={onSubmit} noValidate className="flex flex-col gap-2">
      <input type="hidden" name="period" value={period} />
      <input type="hidden" name="branch_id" value={branchId ?? ""} />
      <div>
        <Button type="submit" disabled={pending} className="px-6">
          {pending ? t("sch.saving") : t("pr.generate")}
        </Button>
      </div>
      <p className="max-w-xl text-xs text-muted-foreground">{t("pr.generateHint")}</p>
      <FormAlert message={formError} />
      <Notice message={state.done ? state.data?.notice : undefined} />
    </form>
  );
}

/** Record a salary payment; the balance is the default amount. */
export function PaymentForm({ payslipId, balanceMinor }: { payslipId: string; balanceMinor: number }) {
  const t = useT();
  const schema = useMemo(() => paymentSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(recordPayment, schema);
  const [amount, setAmount] = useState(rupeesText(balanceMinor));
  const [method, setMethod] = useState<"cash" | "bank">("cash");
  const [paidOn, setPaidOn] = useState(todayPk());
  const [reference, setReference] = useState("");
  // One key per form mount: a lost-answer retry of this submit cannot double-pay.
  const [key] = useState(() => crypto.randomUUID());
  const id = (field: string) => `pr-pay-${field}`;
  // Paid in full: no form — unless this very submit just paid it, so the
  // "Payment recorded." notice stays on screen until the next reload.
  if (balanceMinor <= 0 && !state.done) return null;

  return (
    <form action={formAction} onSubmit={onSubmit} noValidate className="flex flex-col gap-3">
      <input type="hidden" name="payslip_id" value={payslipId} />
      <input type="hidden" name="idempotency_key" value={key} />
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField id={id("amount")} label={t("pr.payAmount")} error={errors.amount}>
          <input name="amount" {...moneyInput} value={amount} onChange={(e) => setAmount(e.target.value)} className={fieldClass} {...fieldAria(id("amount"), errors.amount)} />
        </FormField>
        <FormField id={id("method")} label={t("pr.payMethod")} error={errors.method}>
          <select name="method" value={method} onChange={(e) => setMethod(e.target.value as "cash" | "bank")} className={fieldClass} {...fieldAria(id("method"), errors.method)}>
            <option value="cash">{t("pr.method.cash")}</option>
            <option value="bank">{t("pr.method.bank")}</option>
          </select>
        </FormField>
        <FormField id={id("paid-on")} label={t("pr.paidOn")} error={errors.paid_on}>
          <input name="paid_on" type="date" value={paidOn} onChange={(e) => setPaidOn(e.target.value)} className={fieldClass} {...fieldAria(id("paid-on"), errors.paid_on)} />
        </FormField>
        <FormField id={id("reference")} label={t("pr.reference")} error={errors.reference} hint={t("pr.referenceHint")}>
          <input name="reference" dir="auto" maxLength={200} value={reference} onChange={(e) => setReference(e.target.value)} className={fieldClass} {...fieldAria(id("reference"), errors.reference)} />
        </FormField>
      </div>
      <FormAlert message={formError} />
      <Notice message={state.done ? state.data?.notice : undefined} />
      <Button type="submit" disabled={pending} className="self-start px-6">
        {pending ? t("sch.saving") : t("pr.savePayment")}
      </Button>
    </form>
  );
}

/** Reverse one payment with its reason (shown inline under the payment). */
export function ReverseForm({
  paymentId,
  payslipId,
  reversible,
}: {
  paymentId: string;
  payslipId: string;
  reversible: boolean;
}) {
  const t = useT();
  const schema = useMemo(() => reverseSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(reversePayment, schema);
  const [reason, setReason] = useState("");
  const id = `pr-reverse-${paymentId}`;
  // Already reversed: no form — unless this very submit reversed it, so the
  // notice stays on screen until the next reload.
  if (!reversible && !state.done) return null;
  return (
    <form action={formAction} onSubmit={onSubmit} noValidate className="flex flex-col gap-3 rounded-lg border border-s-4 border-s-[var(--warning-color)] bg-muted/40 p-3">
      <input type="hidden" name="payment_id" value={paymentId} />
      <input type="hidden" name="payslip_id" value={payslipId} />
      <div>
        <p className="text-sm font-semibold">{t("pr.reverseTitle")}</p>
        <p className="text-xs text-muted-foreground">{t("pr.reverseHint")}</p>
      </div>
      <FormField id={id} label={t("pr.reverseReason")} error={errors.reason}>
        <input name="reason" dir="auto" maxLength={NOTE_MAX} value={reason} onChange={(e) => setReason(e.target.value)} className={fieldClass} {...fieldAria(id, errors.reason)} />
      </FormField>
      <FormAlert message={formError} />
      <Notice message={state.done ? state.data?.notice : undefined} />
      <Button type="submit" variant="destructive" disabled={pending} className="self-start px-6">
        {pending ? t("sch.saving") : t("pr.confirmReverse")}
      </Button>
    </form>
  );
}

/** Add an expense category, whole-school or one branch. */
export function CategoryForm({
  branches,
  schoolWide,
}: {
  branches: PayrollBranchChoice[];
  schoolWide: boolean;
}) {
  const t = useT();
  const schema = useMemo(() => categorySchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(saveCategory, schema);
  const [name, setName] = useState("");
  const [branchId, setBranchId] = useState(schoolWide ? "" : (branches[0]?.id ?? ""));
  const id = (field: string) => `pr-cat-${field}`;
  return (
    <form action={formAction} onSubmit={onSubmit} noValidate className="flex flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField id={id("name")} label={t("pr.categoryName")} error={errors.name}>
          <input name="name" dir="auto" maxLength={NAME_MAX} value={name} onChange={(e) => setName(e.target.value)} className={fieldClass} {...fieldAria(id("name"), errors.name)} />
        </FormField>
        <FormField id={id("branch")} label={t("pr.categoryScope")} error={errors.branch_id}>
          <select name="branch_id" value={branchId} onChange={(e) => setBranchId(e.target.value)} className={fieldClass} {...fieldAria(id("branch"), errors.branch_id)}>
            {schoolWide ? <option value="">{t("pr.wholeSchool")}</option> : null}
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </FormField>
      </div>
      <FormAlert message={formError} />
      <Notice message={state.done ? state.data?.notice : undefined} />
      <Button type="submit" disabled={pending} className="self-start px-6">
        {pending ? t("sch.saving") : t("pr.saveCategory")}
      </Button>
    </form>
  );
}

/** Record an expense; categories follow the chosen branch. */
export function ExpenseForm({
  branches,
  categories,
  defaultBranchId,
}: {
  branches: PayrollBranchChoice[];
  categories: ExpenseCategory[];
  defaultBranchId?: string;
}) {
  const t = useT();
  const schema = useMemo(() => expenseSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(saveExpense, schema);
  const [branchId, setBranchId] = useState(defaultBranchId ?? branches[0]?.id ?? "");
  const choices = categoriesForBranch(categories, branchId);
  const [categoryId, setCategoryId] = useState("");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(todayPk());
  const [note, setNote] = useState("");
  const id = (field: string) => `pr-exp-${field}`;
  const chosenCategory = choices.some((c) => c.id === categoryId) ? categoryId : (choices[0]?.id ?? "");

  return (
    <form action={formAction} onSubmit={onSubmit} noValidate className="flex flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField id={id("branch")} label={t("pr.branch")} error={errors.branch_id}>
          <select name="branch_id" value={branchId} onChange={(e) => setBranchId(e.target.value)} className={fieldClass} {...fieldAria(id("branch"), errors.branch_id)}>
            <option value="">{t("pr.err.branch")}</option>
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </FormField>
        <FormField id={id("category")} label={t("pr.category")} error={errors.category_id}>
          <select name="category_id" value={chosenCategory} onChange={(e) => setCategoryId(e.target.value)} className={fieldClass} {...fieldAria(id("category"), errors.category_id)}>
            <option value="">{t("pr.categoryPick")}</option>
            {choices.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </FormField>
        <FormField id={id("amount")} label={t("pr.amount")} error={errors.amount}>
          <input name="amount" {...moneyInput} value={amount} onChange={(e) => setAmount(e.target.value)} className={fieldClass} {...fieldAria(id("amount"), errors.amount)} />
        </FormField>
        <FormField id={id("date")} label={t("pr.expenseDate")} error={errors.expense_date}>
          <input name="expense_date" type="date" value={date} onChange={(e) => setDate(e.target.value)} className={fieldClass} {...fieldAria(id("date"), errors.expense_date)} />
        </FormField>
      </div>
      <FormField id={id("note")} label={t("pr.note")} error={errors.note}>
        <input name="note" dir="auto" maxLength={NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value)} className={fieldClass} {...fieldAria(id("note"), errors.note)} />
      </FormField>
      <FormAlert message={formError} />
      <Notice message={state.done ? state.data?.notice : undefined} />
      <Button type="submit" disabled={pending} className="self-start px-6">
        {pending ? t("sch.saving") : t("pr.saveExpense")}
      </Button>
    </form>
  );
}

/** Approve / reject / cancel one expense, with the reason where one is kept. */
export function DecisionForm({
  expenseId,
  decision,
}: {
  expenseId: string;
  decision: "approve" | "reject" | "cancel";
}) {
  const t = useT();
  const schema = useMemo(() => expenseDecisionSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(decideExpense, schema);
  const [reason, setReason] = useState("");
  const id = `pr-decision-${expenseId}-${decision}`;
  const title =
    decision === "approve" ? t("pr.confirmApprove") : decision === "reject" ? t("pr.confirmReject") : t("pr.confirmCancel");
  const label =
    decision === "reject" ? t("pr.rejectReason") : decision === "cancel" ? t("pr.cancelReason") : t("pr.approveReason");
  return (
    <form action={formAction} onSubmit={onSubmit} noValidate className="flex w-full flex-col gap-3 rounded-lg border border-s-4 border-s-primary bg-muted/40 p-3">
      <input type="hidden" name="expense_id" value={expenseId} />
      <input type="hidden" name="decision" value={decision} />
      <p className="text-sm font-semibold">{title}</p>
      <FormField id={id} label={label} error={errors.reason}>
        <input name="reason" dir="auto" maxLength={NOTE_MAX} value={reason} onChange={(e) => setReason(e.target.value)} className={fieldClass} {...fieldAria(id, errors.reason)} />
      </FormField>
      <FormAlert message={formError} />
      <Notice message={state.done ? state.data?.notice : undefined} />
      <Button type="submit" disabled={pending} variant={decision === "approve" ? "default" : "outline"} className="self-start px-6">
        {pending ? t("sch.saving") : t(decision === "approve" ? "pr.approve" : decision === "reject" ? "pr.reject" : "pr.cancelExpense")}
      </Button>
    </form>
  );
}
