import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { PayslipStatus } from "@/components/payroll/bits";
import type { MyPayslipsBase } from "@/components/payroll/my";
import { PrintButton } from "@/components/fee-desk/print-button";
import { PageHeader } from "@/components/school/bits";
import { LoadProblem, NoAccess } from "@/components/school/server-bits";
import { buttonVariants } from "@/components/ui/button";
import { requireUser } from "@/lib/auth/api";
import { formatDate, formatMonth } from "@/lib/format";
import { getServerLocale, getServerT } from "@/lib/i18n-server";
import { formatRupees } from "@/lib/money";
import { canViewPayroll, uuidParam, type PayslipDetail } from "@/lib/payroll/rules";
import { scall, signal } from "@/lib/school/api";
import type { ShellTenant } from "@/lib/tenant-map";
import { SchoolLogo } from "@/components/branding/school-logo";
import { getCurrentTenant } from "@/lib/tenant";
import { cn } from "@/lib/utils";

/**
 * Browser-print payslip: one A4 portrait sheet in the school's colours
 * (theme tokens + exact colour printing, see `.payslip-sheet` in
 * globals.css). On screen it is the same sheet, readable at 360px.
 */

export async function PayslipSheet({ school, slip }: { school: ShellTenant; slip: PayslipDetail }) {
  const t = await getServerT();
  const locale = await getServerLocale();
  const rows: { label: string; value: number; strong?: boolean }[] = [
    { label: t("pr.basic").replace(" (Rs)", ""), value: slip.basic_minor },
    { label: t("pr.allowances").replace(" (Rs)", ""), value: slip.allowances_minor },
    { label: t("pr.deductions").replace(" (Rs)", ""), value: -slip.deductions_minor },
    { label: t("pr.netSalary"), value: slip.net_minor, strong: true },
    { label: t("pr.paidAmount"), value: slip.paid_minor },
    { label: t("pr.balanceAmount"), value: slip.balance_minor, strong: slip.balance_minor > 0 },
  ];
  return (
    <article
      aria-label={t("pr.payslip")}
      className="payslip-sheet flex flex-col gap-4 bg-card p-4 print:gap-3 print:p-0"
      data-testid="payslip-sheet"
    >
      <header className="flex items-center gap-3 border-b-2 border-primary pb-3 print:pb-2">
        <SchoolLogo name={school.branding.short_name} logoUrl={school.branding.logo_url} size={48} className="print:size-10" />
        <div className="min-w-0 flex-1">
          <p className="break-words text-lg font-bold leading-tight print:text-base">{school.tenant.name}</p>
          <p className="text-sm font-medium text-muted-foreground">
            {t("pr.payslip")} · {formatMonth(slip.period, locale)}
          </p>
        </div>
        <PayslipStatus status={slip.status} />
      </header>

      <dl className="grid grid-cols-2 gap-3">
        <div>
          <dt className="text-xs font-medium text-muted-foreground">{t("pr.staff")}</dt>
          <dd className="break-words font-semibold">
            <bdi>{slip.staff_name}</bdi>
          </dd>
        </div>
        <div>
          <dt className="text-xs font-medium text-muted-foreground">{t("pr.month")}</dt>
          <dd className="font-semibold">{formatMonth(slip.period, locale)}</dd>
        </div>
        <div>
          <dt className="text-xs font-medium text-muted-foreground">{t("pr.employeeNo", { no: "" }).trim()}</dt>
          <dd className="break-words font-semibold">{slip.employee_no}</dd>
        </div>
      </dl>

      <div className="overflow-x-auto print:overflow-visible">
        <table className="w-full min-w-[320px] border-collapse text-sm print:min-w-0">
          <caption className="sr-only">{t("pr.payslip")}</caption>
          <tbody>
            {rows.map((row) => (
              <tr key={row.label} className={cn("border-b last:border-0", row.strong && "bg-muted/50 font-bold")}>
                <th scope="row" className="whitespace-nowrap px-3 py-2 text-left font-medium">
                  {row.label}
                </th>
                <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">{formatRupees(row.value)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {slip.payments.length > 0 ? (
        <div>
          <p className="text-sm font-semibold">{t("pr.payments")}</p>
          <ul className="mt-1 flex flex-col">
            {slip.payments.map((payment) => (
              <li key={payment.id} className="flex min-h-11 flex-wrap items-center gap-x-3 border-b py-1.5 text-sm last:border-0">
                <span className="font-semibold tabular-nums">{formatRupees(payment.amount_minor)}</span>
                <span className="text-muted-foreground">
                  {t(payment.method === "bank" ? "pr.method.bank" : "pr.method.cash")}
                  {" · "}
                  {formatDate(payment.paid_on, locale)}
                  {payment.reference ? (
                    <>
                      {" · "}
                      <bdi>{payment.reference}</bdi>
                    </>
                  ) : null}
                  {payment.reverses_payment_id ? ` · ${t("pr.reversalEntry")}` : ""}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="mt-6 grid grid-cols-2 gap-8 text-sm print:mt-10">
        {[t("pr.signatureOffice"), t("pr.signatureStaff")].map((label) => (
          <div key={label} className="border-t pt-2 font-medium">
            {label}
          </div>
        ))}
      </div>
    </article>
  );
}

async function PrintShell({
  backHref,
  backLabel,
  children,
}: {
  backHref: string;
  backLabel: string;
  children: ReactNode;
}) {
  const t = await getServerT();
  return (
    <div className="flex w-full flex-col gap-4 [overflow-wrap:anywhere]">
      <div className="flex flex-col gap-3 print:hidden">
        <PageHeader title={t("pr.print")} description={t("pr.printHint")} back={{ href: backHref, label: backLabel }} />
        <div className="flex flex-wrap gap-2">
          <PrintButton label={t("pr.print")} />
          <Link href={backHref} className={buttonVariants({ variant: "outline" })}>
            {backLabel}
          </Link>
        </div>
      </div>
      {children}
    </div>
  );
}

const get = () => ({ cache: "no-store" as const, signal: signal() });

/** Office print page (payroll.view). */
export async function OfficePayslipPrintPage({ payslipId: payslipIdParam }: { payslipId: string }) {
  const t = await getServerT();
  const payslipId = uuidParam(payslipIdParam);
  if (!payslipId) notFound();
  const me = await requireUser(`/admin/payroll/payslips/${payslipId}`);
  if (!canViewPayroll(me.permissions)) return <NoAccess />;
  const [result, school] = await Promise.all([
    scall((c) =>
      c.GET("/api/v1/payroll/payslips/{payslip_id}", { ...get(), params: { path: { payslip_id: payslipId } } }),
    ),
    getCurrentTenant(),
  ]);
  if (result.kind !== "ok") return <LoadProblem result={result} />;
  return (
    <PrintShell backHref={`/admin/payroll/payslips/${payslipId}`} backLabel={t("pr.back")}>
      <PayslipSheet school={school} slip={result.data} />
    </PrintShell>
  );
}

/** Own print page (linked staff only — the API 404s anyone else's slip). */
export async function MyPayslipPrintPage({
  base,
  payslipId: payslipIdParam,
}: {
  base: MyPayslipsBase;
  payslipId: string;
}) {
  const t = await getServerT();
  const payslipId = uuidParam(payslipIdParam);
  if (!payslipId) notFound();
  await requireUser(`${base}/${payslipId}`);
  const [result, school] = await Promise.all([
    scall((c) =>
      c.GET("/api/v1/payroll/my-payslips/{payslip_id}", { ...get(), params: { path: { payslip_id: payslipId } } }),
    ),
    getCurrentTenant(),
  ]);
  if (result.kind !== "ok") return <LoadProblem result={result} />;
  return (
    <PrintShell backHref={`${base}/${payslipId}`} backLabel={t("pr.backMine")}>
      <PayslipSheet school={school} slip={result.data} />
    </PrintShell>
  );
}
