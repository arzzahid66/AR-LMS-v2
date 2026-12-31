import Link from "next/link";
import { notFound } from "next/navigation";
import {
  ExpenseLine,
  PayrollEmpty,
  PayrollSection,
  PayslipCard,
  SummaryCards,
} from "@/components/payroll/bits";
import {
  CategoryForm,
  DecisionForm,
  ExpenseForm,
  GenerateForm,
  PaymentForm,
  ReverseForm,
  StructureForm,
} from "@/components/payroll/forms";
import { ActionButton } from "@/components/school/action-button";
import { PageHeader, Pill } from "@/components/school/bits";
import { LoadProblem, NoAccess } from "@/components/school/server-bits";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { requireUser } from "@/lib/auth/api";
import { formatDate, formatMonth } from "@/lib/format";
import { getServerLocale, getServerT } from "@/lib/i18n-server";
import { formatRupees } from "@/lib/money";
import { toggleCategory } from "@/lib/payroll/actions";
import { loadPayrollPickers, type PayrollBranchChoice, type PayrollStaffChoice } from "@/lib/payroll/pickers";
import {
  canApproveExpenses,
  canManagePayroll,
  canReversePayroll,
  canViewPayroll,
  currentPeriod,
  expenseActions,
  groupStructures,
  isPeriod,
  paymentReversible,
  uuidParam,
  type PayslipDetail,
} from "@/lib/payroll/rules";
import { scall, signal } from "@/lib/school/api";
import { cn } from "@/lib/utils";

const shell = "flex w-full flex-col gap-6 [overflow-wrap:anywhere]";
const get = () => ({ cache: "no-store" as const, signal: signal() });

export type PayrollQuery = {
  period?: string;
  branch?: string;
  structure?: string; // "new" or a staff id (new version)
  expense?: string;
  category?: string;
  decide?: string; // expense id with its decision form open
  decision?: string;
};

/**
 * Office salaries & expenses: month P&L, payslips + generate, salary
 * structures (version history), expenses with approval, and categories.
 * Reads need payroll.view; every write button follows its own permission
 * (manage / approve / reverse) and the API re-checks branch scope.
 */
export async function OfficePayrollPage({ query }: { query: PayrollQuery }) {
  const t = await getServerT();
  const locale = await getServerLocale();
  const me = await requireUser("/admin/payroll");
  if (!canViewPayroll(me.permissions)) return <NoAccess />;
  const manage = canManagePayroll(me.permissions);
  const period = isPeriod(query.period) ? query.period : currentPeriod();
  const pickers = manage ? await loadPayrollPickers(me) : { branches: [], staff: [], schoolWide: false };
  const branchId =
    query.branch && pickers.branches.some((b) => b.id === query.branch) ? query.branch : undefined;
  const branchQuery = branchId ? { branch_id: branchId } : {};

  const [summary, payslips, structures, categories, expenses] = await Promise.all([
    scall((c) =>
      c.GET("/api/v1/payroll/summary", { ...get(), params: { query: { period, ...branchQuery } } }),
    ),
    scall((c) =>
      c.GET("/api/v1/payroll/payslips", { ...get(), params: { query: { period, ...branchQuery } } }),
    ),
    scall((c) => c.GET("/api/v1/payroll/structures", { ...get(), params: { query: { ...branchQuery } } })),
    scall((c) =>
      c.GET("/api/v1/payroll/expense-categories", {
        ...get(),
        params: { query: { include_inactive: true } },
      }),
    ),
    scall((c) =>
      c.GET("/api/v1/payroll/expenses", { ...get(), params: { query: { period, ...branchQuery } } }),
    ),
  ]);

  const header = <PageHeader title={t("pr.title")} description={t("pr.office.desc")} />;
  if (summary.kind !== "ok") {
    return (
      <div className={shell}>
        {header}
        <LoadProblem result={summary} />
      </div>
    );
  }

  const href = (patch: Record<string, string | undefined>) => {
    const params = new URLSearchParams({ period, ...(branchId ? { branch: branchId } : {}) });
    for (const [key, value] of Object.entries(patch)) {
      if (value) params.set(key, value);
      else params.delete(key);
    }
    return `/admin/payroll?${params.toString()}`;
  };
  const branchName = (id: string | null) =>
    id === null ? t("pr.wholeSchool") : pickers.branches.find((b) => b.id === id)?.name;

  // Staff choices: the payroll pickers (manage scope), plus everyone who
  // already has a structure (so their next version can be saved either way).
  const staffChoices = new Map<string, PayrollStaffChoice>(pickers.staff.map((s) => [s.id, s]));
  if (structures.kind === "ok") {
    for (const s of structures.data) {
      if (!staffChoices.has(s.staff_id)) {
        staffChoices.set(s.staff_id, {
          id: s.staff_id,
          name: s.staff_name,
          employeeNo: s.employee_no,
          branchId: s.branch_id,
        });
      }
    }
  }
  const staff = [...staffChoices.values()].sort((a, b) => a.name.localeCompare(b.name));

  // Branch choices for the expense form: the payroll pickers (manage scope),
  // else the branch ids payroll already knows as a fallback.
  let expenseBranches: PayrollBranchChoice[] = pickers.branches;
  if (expenseBranches.length === 0) {
    const ids = new Set<string>();
    if (payslips.kind === "ok") for (const p of payslips.data) ids.add(p.branch_id);
    if (structures.kind === "ok") for (const s of structures.data) ids.add(s.branch_id);
    if (expenses.kind === "ok") for (const e of expenses.data) ids.add(e.branch_id);
    if (categories.kind === "ok") for (const c of categories.data) if (c.branch_id) ids.add(c.branch_id);
    expenseBranches = [...ids].map((id, i) => ({
      id,
      name: ids.size === 1 ? t("pr.yourBranch") : `${t("pr.branch")} ${i + 1}`,
    }));
  }

  const structureGroups = structures.kind === "ok" ? groupStructures(structures.data) : [];
  const editingGroup =
    query.structure && query.structure !== "new"
      ? structureGroups.find((g) => g.staffId === uuidParam(query.structure))
      : undefined;
  const decideId = uuidParam(query.decide);
  const decision =
    query.decision === "approve" || query.decision === "reject" || query.decision === "cancel"
      ? query.decision
      : undefined;

  return (
    <div className={shell}>
      {header}
      {!manage && !canApproveExpenses(me.permissions) && !canReversePayroll(me.permissions) ? (
        <Card>
          <CardDescription>{t("pr.viewOnly")}</CardDescription>
        </Card>
      ) : null}

      <form method="get" action="/admin/payroll" className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <div className="flex min-w-0 flex-col gap-1 sm:w-56">
          <label htmlFor="pr-period" className="text-sm font-medium">
            {t("pr.month")}
          </label>
          <input id="pr-period" name="period" type="month" defaultValue={period} className={fieldClass} />
        </div>
        {pickers.branches.length > 1 ? (
          <div className="flex min-w-0 flex-col gap-1 sm:w-64">
            <label htmlFor="pr-branch" className="text-sm font-medium">
              {t("pr.branch")}
            </label>
            <select id="pr-branch" name="branch" defaultValue={branchId ?? ""} className={fieldClass}>
              <option value="">{t("pr.allBranches")}</option>
              {pickers.branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        <button type="submit" className={buttonVariants({ variant: "outline" })}>
          {t("pr.show")}
        </button>
        <Link href="/admin/my-payslips" className={cn(buttonVariants({ variant: "ghost" }), "sm:ms-auto")}>
          {t("nav.myPayslips")}
        </Link>
      </form>

      <PayrollSection title={`${t("pr.summary")} · ${formatMonth(period, locale)}`} hint={t("pr.summaryHint")}>
        <SummaryCards summary={summary.data} />
      </PayrollSection>

      <PayrollSection title={t("pr.payslips")} hint={t("pr.payslipsHint", { month: formatMonth(period, locale) })}>
        {manage ? <GenerateForm period={period} branchId={branchId} /> : null}
        {payslips.kind !== "ok" ? (
          <LoadProblem result={payslips} />
        ) : payslips.data.length === 0 ? (
          <PayrollEmpty title={t("pr.noPayslips")} hint={manage ? t("pr.noPayslipsHint") : undefined} />
        ) : (
          <ul className="flex flex-col gap-2">
            {payslips.data.map((slip) => (
              <li key={slip.id}>
                <PayslipCard slip={slip} href={`/admin/payroll/payslips/${slip.id}`} />
              </li>
            ))}
          </ul>
        )}
      </PayrollSection>

      <PayrollSection title={t("pr.structures")} hint={t("pr.structuresHint")}>
        {manage && query.structure === "new" ? (
          <Card className="flex flex-col gap-3 border-s-4 border-s-primary">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle className="text-base">{t("pr.addStructure")}</CardTitle>
              <Link href={href({ structure: undefined })} className={buttonVariants({ variant: "ghost" })}>
                {t("pr.back")}
              </Link>
            </div>
            {staff.length === 0 ? (
              <p role="alert" className="text-sm text-muted-foreground">
                {t("pr.noStaffPicker")}
              </p>
            ) : (
              <StructureForm idPrefix="pr-structure-new" staff={staff} period={period} />
            )}
          </Card>
        ) : manage && editingGroup ? (
          <Card className="flex flex-col gap-3 border-s-4 border-s-primary">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle className="text-base">
                {t("pr.editStructure")} · <bdi>{editingGroup.staffName}</bdi>
              </CardTitle>
              <Link href={href({ structure: undefined })} className={buttonVariants({ variant: "ghost" })}>
                {t("pr.back")}
              </Link>
            </div>
            <StructureForm
              idPrefix={`pr-structure-${editingGroup.staffId}`}
              staff={staff}
              period={period}
              initial={editingGroup.versions[0]}
              fixedStaff={staffChoices.get(editingGroup.staffId)}
            />
          </Card>
        ) : manage ? (
          <Link href={href({ structure: "new" })} className={cn(buttonVariants({ variant: "outline" }), "self-start")}>
            {t("pr.addStructure")}
          </Link>
        ) : null}

        {structures.kind !== "ok" ? (
          <LoadProblem result={structures} />
        ) : structureGroups.length === 0 ? (
          <PayrollEmpty title={t("pr.noStructures")} hint={manage ? t("pr.noStructuresHint") : undefined} />
        ) : (
          <ul className="flex flex-col gap-2">
            {structureGroups.map((group) => (
              <li key={group.staffId} className="rounded-xl border bg-card p-4 shadow-sm" data-testid="structure-group">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="min-w-0 flex-1 break-words font-semibold">
                    <bdi>{group.staffName}</bdi>
                    <span className="font-normal text-muted-foreground">
                      {" · "}
                      {t("pr.employeeNo", { no: group.employeeNo })}
                    </span>
                  </p>
                  {manage ? (
                    <Link
                      href={href({ structure: group.staffId })}
                      aria-label={`${t("pr.editStructure")}: ${group.staffName}`}
                      className={buttonVariants({ variant: "ghost" })}
                    >
                      {t("pr.editStructure")}
                    </Link>
                  ) : null}
                </div>
                <ul className="mt-1 flex flex-col">
                  {group.versions.map((version, index) => (
                    <li
                      key={version.id}
                      className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 border-b py-1.5 last:border-0"
                    >
                      <span className="text-sm font-medium">{t("pr.fromMonth", { month: formatMonth(version.effective_month, locale) })}</span>
                      <Pill tone={index === 0 ? "good" : "muted"}>
                        {t(index === 0 ? "pr.currentVersion" : "pr.olderVersion")}
                      </Pill>
                      <span className="text-sm text-muted-foreground tabular-nums">
                        {t("pr.basic").replace(" (Rs)", "")} {formatRupees(version.basic_minor)}
                        {" + "}
                        {formatRupees(version.allowances_minor)}
                        {" − "}
                        {formatRupees(version.deductions_minor)}
                        {" = "}
                        <span className="font-bold text-foreground">{formatRupees(version.net_minor)}</span>
                      </span>
                      {version.note ? (
                        <span className="text-sm text-muted-foreground">
                          <bdi>{version.note}</bdi>
                        </span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        )}
      </PayrollSection>

      <PayrollSection title={t("pr.expenses")} hint={t("pr.expensesHint")}>
        {manage && query.expense === "1" ? (
          <Card className="flex flex-col gap-3 border-s-4 border-s-primary">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle className="text-base">{t("pr.addExpense")}</CardTitle>
              <Link href={href({ expense: undefined })} className={buttonVariants({ variant: "ghost" })}>
                {t("pr.back")}
              </Link>
            </div>
            {categories.kind === "ok" && categories.data.every((c) => !c.is_active) ? (
              <p role="alert" className="text-sm text-muted-foreground">
                {t("pr.noCategories")}
              </p>
            ) : expenseBranches.length === 0 ? (
              <p role="alert" className="text-sm text-muted-foreground">
                {t("pr.err.noBranchPicker")}
              </p>
            ) : categories.kind === "ok" ? (
              <ExpenseForm branches={expenseBranches} categories={categories.data} defaultBranchId={branchId} />
            ) : (
              <LoadProblem result={categories} />
            )}
          </Card>
        ) : manage ? (
          <Link href={href({ expense: "1" })} className={cn(buttonVariants({ variant: "outline" }), "self-start")}>
            {t("pr.addExpense")}
          </Link>
        ) : null}

        {expenses.kind !== "ok" ? (
          <LoadProblem result={expenses} />
        ) : expenses.data.length === 0 ? (
          <PayrollEmpty title={t("pr.noExpenses")} />
        ) : (
          <ul className="flex flex-col gap-2">
            {expenses.data.map((expense) => {
              const actions = expenseActions(expense.status, me.permissions);
              const open = decideId === expense.id && decision !== undefined;
              return (
                <li
                  key={expense.id}
                  className="flex flex-wrap items-start gap-3 rounded-xl border border-s-4 border-s-primary bg-card p-4 shadow-sm"
                  data-testid="expense-row"
                >
                  <ExpenseLine expense={expense} branchName={branchName(expense.branch_id)} />
                  <span className="flex flex-wrap gap-1">
                    {actions.approve ? (
                      <Link href={href({ decide: expense.id, decision: "approve" })} className={buttonVariants({ variant: "outline" })}>
                        {t("pr.approve")}
                      </Link>
                    ) : null}
                    {actions.reject ? (
                      <Link href={href({ decide: expense.id, decision: "reject" })} className={buttonVariants({ variant: "ghost" })}>
                        {t("pr.reject")}
                      </Link>
                    ) : null}
                    {actions.cancel ? (
                      <Link href={href({ decide: expense.id, decision: "cancel" })} className={buttonVariants({ variant: "ghost" })}>
                        {t("pr.cancelExpense")}
                      </Link>
                    ) : null}
                  </span>
                  {open ? <DecisionForm expenseId={expense.id} decision={decision} /> : null}
                </li>
              );
            })}
          </ul>
        )}
      </PayrollSection>

      <PayrollSection title={t("pr.categories")} hint={t("pr.categoriesHint")}>
        {manage && query.category === "1" ? (
          <Card className="flex flex-col gap-3 border-s-4 border-s-primary">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle className="text-base">{t("pr.addCategory")}</CardTitle>
              <Link href={href({ category: undefined })} className={buttonVariants({ variant: "ghost" })}>
                {t("pr.back")}
              </Link>
            </div>
            {expenseBranches.length === 0 && !pickers.schoolWide ? (
              <p role="alert" className="text-sm text-muted-foreground">
                {t("pr.err.noBranchPicker")}
              </p>
            ) : (
              <CategoryForm branches={expenseBranches} schoolWide={pickers.schoolWide} />
            )}
          </Card>
        ) : manage ? (
          <Link href={href({ category: "1" })} className={cn(buttonVariants({ variant: "outline" }), "self-start")}>
            {t("pr.addCategory")}
          </Link>
        ) : null}

        {categories.kind !== "ok" ? (
          <LoadProblem result={categories} />
        ) : categories.data.length === 0 ? (
          <PayrollEmpty title={t("pr.noCategories")} />
        ) : (
          <ul className="flex flex-col gap-2">
            {categories.data.map((category) => (
              <li
                key={category.id}
                className="flex flex-wrap items-center gap-3 rounded-xl border bg-card p-4 shadow-sm"
                data-testid="category-row"
              >
                <span className="min-w-0 flex-1 basis-48">
                  <span className="block break-words font-semibold">
                    <bdi>{category.name}</bdi>
                  </span>
                  <span className="block text-sm text-muted-foreground">
                    {branchName(category.branch_id) ?? t("pr.branch")}
                    {!category.is_active ? ` · ${t("pr.switchedOff")}` : ""}
                  </span>
                </span>
                {manage ? (
                  <ActionButton
                    action={toggleCategory}
                    fields={{ category_id: category.id, is_active: category.is_active ? "0" : "1" }}
                    label={t(category.is_active ? "pr.switchOff" : "pr.switchOn")}
                    variant="ghost"
                    lostMessage="pr.err.lost"
                  />
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </PayrollSection>
    </div>
  );
}

/** Amount lines shared by the office detail and the print sheet. */
export async function PayslipAmounts({ slip }: { slip: PayslipDetail }) {
  const t = await getServerT();
  const rows: { label: string; value: number; strong?: boolean }[] = [
    { label: t("pr.basic").replace(" (Rs)", ""), value: slip.basic_minor },
    { label: t("pr.allowances").replace(" (Rs)", ""), value: slip.allowances_minor },
    { label: t("pr.deductions").replace(" (Rs)", ""), value: -slip.deductions_minor },
    { label: t("pr.netSalary"), value: slip.net_minor, strong: true },
    { label: t("pr.paidAmount"), value: slip.paid_minor },
    { label: t("pr.balanceAmount"), value: slip.balance_minor, strong: slip.balance_minor > 0 },
  ];
  return (
    <dl className="flex flex-col">
      {rows.map((row) => (
        <div
          key={row.label}
          className={cn(
            "flex min-h-11 items-center justify-between gap-3 border-b py-1.5 last:border-0",
            row.strong && "font-bold",
          )}
        >
          <dt className="text-sm">{row.label}</dt>
          <dd className="tabular-nums">{formatRupees(row.value)}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Office payslip detail: amounts, payment history, record + reverse. */
export async function OfficePayslipPage({
  payslipId: payslipIdParam,
  reverse,
}: {
  payslipId: string;
  reverse?: string;
}) {
  const t = await getServerT();
  const locale = await getServerLocale();
  const payslipId = uuidParam(payslipIdParam);
  if (!payslipId) notFound();
  const me = await requireUser(`/admin/payroll/payslips/${payslipId}`);
  if (!canViewPayroll(me.permissions)) return <NoAccess />;
  const manage = canManagePayroll(me.permissions);
  const reversePerm = canReversePayroll(me.permissions);
  const result = await scall((c) =>
    c.GET("/api/v1/payroll/payslips/{payslip_id}", {
      ...get(),
      params: { path: { payslip_id: payslipId } },
    }),
  );
  if (result.kind !== "ok") {
    return (
      <div className={shell}>
        <PageHeader title={t("pr.payslip")} back={{ href: "/admin/payroll", label: t("pr.back") }} />
        <LoadProblem result={result} />
      </div>
    );
  }
  const slip = result.data;
  const reverseId = uuidParam(reverse);
  return (
    <div className={shell}>
      <PageHeader
        title={`${t("pr.payslip")} · ${formatMonth(slip.period, locale)}`}
        description={`${slip.staff_name} · ${t("pr.employeeNo", { no: slip.employee_no })}`}
        back={{ href: `/admin/payroll?period=${slip.period}`, label: t("pr.back") }}
      />
      <Card className="flex flex-col gap-3 border-s-4 border-s-primary">
        <PayslipAmounts slip={slip} />
        <div className="flex flex-wrap gap-2">
          <Link href={`/admin/payroll/payslips/${slip.id}/print`} className={buttonVariants({ variant: "outline" })}>
            {t("pr.print")}
          </Link>
        </div>
      </Card>

      {manage && slip.status !== "void" ? (
        <Card className="flex flex-col gap-3">
          <CardTitle className="text-base">{t("pr.recordPayment")}</CardTitle>
          <PaymentForm payslipId={slip.id} balanceMinor={slip.balance_minor} />
        </Card>
      ) : null}

      <PayrollSection title={t("pr.payments")}>
        {slip.payments.length === 0 ? (
          <PayrollEmpty title={t("pr.noPayments")} />
        ) : (
          <ul className="flex flex-col gap-2">
            {slip.payments.map((payment) => (
              <li key={payment.id} className="flex flex-col gap-2 rounded-xl border bg-card p-4 shadow-sm" data-testid="payment-row">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="min-w-0 flex-1 basis-48">
                    <span className="block font-semibold tabular-nums">
                      {formatRupees(payment.amount_minor)}
                      {payment.reverses_payment_id ? (
                        <span className="ms-2">
                          <Pill tone="warn">{t("pr.reversalEntry")}</Pill>
                        </span>
                      ) : payment.reversed_by_payment_id ? (
                        <span className="ms-2">
                          <Pill tone="muted">{t("pr.reversed")}</Pill>
                        </span>
                      ) : null}
                    </span>
                    <span className="block text-sm text-muted-foreground">
                      {t(payment.method === "bank" ? "pr.method.bank" : "pr.method.cash")}
                      {" · "}
                      {formatDate(payment.paid_on, locale)}
                      {payment.reference ? (
                        <>
                          {" · "}
                          <bdi>{payment.reference}</bdi>
                        </>
                      ) : null}
                      {payment.reason ? (
                        <>
                          {" · "}
                          <bdi>{payment.reason}</bdi>
                        </>
                      ) : null}
                    </span>
                  </span>
                  {reversePerm && paymentReversible(payment) ? (
                    <Link
                      href={`/admin/payroll/payslips/${slip.id}?reverse=${payment.id}`}
                      className={buttonVariants({ variant: "ghost" })}
                    >
                      {t("pr.reverse")}
                    </Link>
                  ) : null}
                </div>
                {reversePerm && reverseId === payment.id ? (
                  <ReverseForm paymentId={payment.id} payslipId={slip.id} reversible={paymentReversible(payment)} />
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </PayrollSection>
    </div>
  );
}
