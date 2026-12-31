import Link from "next/link";
import { notFound } from "next/navigation";
import { PayrollEmpty, PayslipCard, PayrollSection } from "@/components/payroll/bits";
import { PayslipAmounts } from "@/components/payroll/office";
import { PageHeader, Pill } from "@/components/school/bits";
import { LoadProblem } from "@/components/school/server-bits";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { requireUser } from "@/lib/auth/api";
import { formatDate, formatMonth } from "@/lib/format";
import { getServerLocale, getServerT } from "@/lib/i18n-server";
import { formatRupees } from "@/lib/money";
import { uuidParam } from "@/lib/payroll/rules";
import { scall, signal } from "@/lib/school/api";

const shell = "flex w-full flex-col gap-4 [overflow-wrap:anywhere]";
const get = () => ({ cache: "no-store" as const, signal: signal() });

export type MyPayslipsBase = "/teacher/payslips" | "/admin/my-payslips";

/** One's own payslips (linked staff login only; the API answers 403 otherwise). */
export async function MyPayslipsPage({ base }: { base: MyPayslipsBase }) {
  const t = await getServerT();
  await requireUser(base);
  const result = await scall((c) => c.GET("/api/v1/payroll/my-payslips", get()));
  const header = <PageHeader title={t("nav.myPayslips")} description={t("pr.my.desc")} />;
  if (result.kind === "forbidden") {
    return (
      <div className={shell}>
        {header}
        <PayrollEmpty title={t("pr.myNoStaff")} />
      </div>
    );
  }
  if (result.kind !== "ok") {
    return (
      <div className={shell}>
        {header}
        <LoadProblem result={result} />
      </div>
    );
  }
  return (
    <div className={shell}>
      {header}
      {result.data.length === 0 ? (
        <PayrollEmpty title={t("pr.myNone")} />
      ) : (
        <ul className="flex flex-col gap-2">
          {result.data.map((slip) => (
            <li key={slip.id}>
              <PayslipCard slip={slip} href={`${base}/${slip.id}`} showStaff={false} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** One of one's own payslips: amounts, payments received, print. Read-only. */
export async function MyPayslipPage({ base, payslipId: payslipIdParam }: { base: MyPayslipsBase; payslipId: string }) {
  const t = await getServerT();
  const locale = await getServerLocale();
  const payslipId = uuidParam(payslipIdParam);
  if (!payslipId) notFound();
  await requireUser(`${base}/${payslipId}`);
  const result = await scall((c) =>
    c.GET("/api/v1/payroll/my-payslips/{payslip_id}", {
      ...get(),
      params: { path: { payslip_id: payslipId } },
    }),
  );
  if (result.kind !== "ok") {
    return (
      <div className={shell}>
        <PageHeader title={t("pr.payslip")} back={{ href: base, label: t("pr.backMine") }} />
        <LoadProblem result={result} />
      </div>
    );
  }
  const slip = result.data;
  return (
    <div className={shell}>
      <PageHeader
        title={`${t("pr.payslip")} · ${formatMonth(slip.period, locale)}`}
        description={`${slip.staff_name} · ${t("pr.employeeNo", { no: slip.employee_no })}`}
        back={{ href: base, label: t("pr.backMine") }}
      />
      <Card className="flex flex-col gap-3 border-s-4 border-s-primary">
        <PayslipAmounts slip={slip} />
        <div className="flex flex-wrap gap-2">
          <Link href={`${base}/${slip.id}/print`} className={buttonVariants({ variant: "outline" })}>
            {t("pr.print")}
          </Link>
        </div>
      </Card>
      <PayrollSection title={t("pr.payments")}>
        {slip.payments.length === 0 ? (
          <PayrollEmpty title={t("pr.noPayments")} />
        ) : (
          <ul className="flex flex-col gap-2">
            {slip.payments.map((payment) => (
              <li key={payment.id} className="rounded-xl border bg-card p-4 shadow-sm" data-testid="payment-row">
                <p className="font-semibold tabular-nums">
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
                </p>
                <p className="text-sm text-muted-foreground">
                  {t(payment.method === "bank" ? "pr.method.bank" : "pr.method.cash")}
                  {" · "}
                  {formatDate(payment.paid_on, locale)}
                  {payment.reference ? (
                    <>
                      {" · "}
                      <bdi>{payment.reference}</bdi>
                    </>
                  ) : null}
                </p>
              </li>
            ))}
          </ul>
        )}
      </PayrollSection>
    </div>
  );
}

/** The way to one's own payslips from Home. Hidden when this login has no
 *  linked staff record (the API says so), like the my-leave link. */
export async function MyPayslipsLink({ href, className }: { href: string; className?: string }) {
  const t = await getServerT();
  const result = await scall((c) => c.GET("/api/v1/payroll/my-payslips", get()));
  if (result.kind === "forbidden") return null;
  return (
    <Link href={href} className={className}>
      {t("nav.myPayslips")}
    </Link>
  );
}
