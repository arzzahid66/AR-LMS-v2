import Link from "next/link";
import { Pill } from "@/components/school/bits";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { formatMonth } from "@/lib/format";
import { getServerLocale, getServerT } from "@/lib/i18n-server";
import { formatRupees } from "@/lib/money";
import {
  expenseStatusKey,
  payslipStatusKey,
  type Expense,
  type Payslip,
  type PayrollSummary,
} from "@/lib/payroll/rules";
import { cn } from "@/lib/utils";

/** Payslip status pill: paid green, partly paid amber, unpaid/replaced quiet. */
export async function PayslipStatus({ status }: { status: string }) {
  const t = await getServerT();
  return (
    <Pill tone={status === "paid" ? "good" : status === "partial" ? "warn" : "muted"}>
      {t(payslipStatusKey(status))}
    </Pill>
  );
}

/** Expense status pill: approved green, waiting amber, rejected/cancelled quiet. */
export async function ExpenseStatus({ status }: { status: string }) {
  const t = await getServerT();
  return (
    <Pill tone={status === "approved" ? "good" : status === "pending" ? "warn" : "muted"}>
      {t(expenseStatusKey(status))}
    </Pill>
  );
}

/** One payslip as a tappable card (office list + own list). */
export async function PayslipCard({ slip, href, showStaff = true }: { slip: Payslip; href: string; showStaff?: boolean }) {
  const t = await getServerT();
  const locale = await getServerLocale();
  return (
    <Link
      href={href}
      className="flex min-h-11 flex-col gap-1.5 rounded-xl border border-s-4 border-s-primary bg-card p-4 text-card-foreground shadow-sm transition-colors hover:bg-muted"
      data-testid="payslip-card"
    >
      <span className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 break-words text-base font-semibold">
          {showStaff ? (
            <bdi>{slip.staff_name}</bdi>
          ) : (
            t("pr.payslipFor", { month: formatMonth(slip.period, locale) })
          )}
        </span>
        <span className="text-base font-bold tabular-nums">{formatRupees(slip.net_minor)}</span>
        <PayslipStatus status={slip.status} />
      </span>
      <span className="text-sm text-muted-foreground">
        {showStaff ? `${t("pr.employeeNo", { no: slip.employee_no })} · ` : ""}
        {t("pr.paidOf", { paid: formatRupees(slip.paid_minor), net: formatRupees(slip.net_minor) })}
        {slip.balance_minor > 0 ? ` · ${t("pr.balanceLeft", { amount: formatRupees(slip.balance_minor) })}` : ""}
      </span>
    </Link>
  );
}

/** The month P&L as summary cards; net is the school-colour hero card. */
export async function SummaryCards({ summary }: { summary: PayrollSummary }) {
  const t = await getServerT();
  const cells: { label: string; value: string; hint?: string }[] = [
    {
      label: t("pr.income"),
      value: summary.income_minor === null ? t("pr.incomeUnknown") : formatRupees(summary.income_minor),
      hint: summary.income_minor === null ? t("pr.incomeUnknownHint") : undefined,
    },
    {
      label: t("pr.expensesApproved"),
      value: formatRupees(summary.expenses_approved_minor),
      hint:
        summary.expenses_pending_count > 0
          ? t("pr.expensesPending", {
              count: String(summary.expenses_pending_count),
              amount: formatRupees(summary.expenses_pending_minor),
            })
          : undefined,
    },
    { label: t("pr.salariesDue"), value: formatRupees(summary.salaries_due_minor) },
    { label: t("pr.salariesPaid"), value: formatRupees(summary.salaries_paid_minor) },
    { label: t("pr.salariesBalance"), value: formatRupees(summary.salaries_balance_minor) },
  ];
  return (
    <div className="flex flex-col gap-3">
      <div className="rounded-xl bg-primary bg-[image:var(--primary-gradient)] p-4 text-primary-foreground shadow-sm md:p-5">
        <p className="text-sm font-medium opacity-90">{t("pr.net")}</p>
        <p className="mt-1 break-words text-3xl font-bold tabular-nums" data-testid="payroll-net">
          {summary.net_minor === null ? t("pr.incomeUnknown") : formatRupees(summary.net_minor)}
        </p>
        <p className="mt-1 text-xs opacity-90">{t("pr.netHint")}</p>
      </div>
      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        {cells.map((cell) => (
          <div key={cell.label} className="min-w-0 rounded-xl border bg-card p-3 shadow-sm md:p-4">
            <dt className="text-xs font-medium text-muted-foreground">{cell.label}</dt>
            <dd className="mt-1 break-words text-lg font-bold tabular-nums">{cell.value}</dd>
            {cell.hint ? <dd className="mt-0.5 text-xs text-muted-foreground">{cell.hint}</dd> : null}
          </div>
        ))}
      </dl>
      {summary.expenses_by_category.length > 0 ? (
        <div className="rounded-xl border bg-card p-3 shadow-sm md:p-4">
          <p className="text-sm font-semibold">{t("pr.byCategory")}</p>
          <ul className="mt-2 flex flex-col">
            {summary.expenses_by_category.map((row) => (
              <li
                key={row.category_id}
                className="flex min-h-11 items-center justify-between gap-3 border-b py-1 last:border-0"
              >
                <span className="min-w-0 break-words text-sm">
                  <bdi>{row.category_name}</bdi>
                </span>
                <span className="shrink-0 text-sm font-semibold tabular-nums">
                  {formatRupees(row.approved_minor)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

/** One expense row (amount, category, date, status, decision reason). */
export async function ExpenseLine({ expense, branchName }: { expense: Expense; branchName?: string }) {
  const t = await getServerT();
  const reason = expense.status === "cancelled" ? expense.cancel_reason : expense.decision_reason;
  return (
    <div className="min-w-0 flex-1 basis-56">
      <p className="flex flex-wrap items-center gap-2">
        <span className="break-words font-semibold">
          <bdi>{expense.category_name}</bdi>
        </span>
        <ExpenseStatus status={expense.status} />
      </p>
      <p className="text-sm text-muted-foreground">
        <span className="font-semibold text-foreground tabular-nums">{formatRupees(expense.amount_minor)}</span>
        {" · "}
        {expense.expense_date}
        {branchName ? ` · ${branchName}` : ""}
        {expense.note ? (
          <>
            {" · "}
            <bdi>{expense.note}</bdi>
          </>
        ) : null}
      </p>
      {reason ? (
        <p className="text-sm text-muted-foreground">
          {t("pr.decisionReason")}: <bdi>{reason}</bdi>
        </p>
      ) : null}
    </div>
  );
}

/** Empty state card (plain words + what to do next). */
export function PayrollEmpty({ title, hint }: { title: string; hint?: string }) {
  return (
    <Card>
      <CardTitle>{title}</CardTitle>
      {hint ? <CardDescription>{hint}</CardDescription> : null}
    </Card>
  );
}

/** Loading skeleton for payroll screens (route `loading.tsx`). */
export function PayrollSkeleton() {
  return (
    <div className="flex w-full flex-col gap-4" aria-busy="true">
      <div className="h-7 w-56 animate-pulse rounded-md bg-muted" />
      <div className="h-4 w-80 max-w-full animate-pulse rounded-md bg-muted" />
      <div className="h-28 animate-pulse rounded-xl bg-muted" />
      <div className="grid grid-cols-2 gap-3">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="h-20 animate-pulse rounded-xl border bg-card" />
        ))}
      </div>
    </div>
  );
}

/** Section heading with its plain-words hint and an optional action link. */
export function PayrollSection({
  title,
  hint,
  children,
  className,
}: {
  title: string;
  hint?: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section aria-label={title} className={cn("flex flex-col gap-3", className)}>
      <div>
        <h2 className="text-base font-semibold">{title}</h2>
        {hint ? <p className="text-sm text-muted-foreground">{hint}</p> : null}
      </div>
      {children}
    </section>
  );
}
