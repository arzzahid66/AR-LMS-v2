import Link from "next/link";
import { notFound } from "next/navigation";
import { FeeProblem } from "@/components/fee-desk/bits";
import { ChallanPrintSheet } from "@/components/fee-desk/challan-print-sheet";
import { PrintButton } from "@/components/fee-desk/print-button";
import { PageHeader } from "@/components/school/bits";
import { NoAccess } from "@/components/school/server-bits";
import { buttonVariants } from "@/components/ui/button";
import { getServerT } from "@/lib/i18n-server";
import { settingsUser } from "@/lib/school/access";
import { UUID_RE, scall, signal } from "@/lib/school/api";
import { can } from "@/lib/school/permissions";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";

// Browser-print 3-up challan sheet (M6): same GET /fees/challans/{id} detail
// as the challan screen, laid out Bank/School/Parent on one A4 sheet. Class-
// wide printing stays on the class PDF (one file, no N detail calls from here).
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const t = await getServerT();
  if (!isApiMode()) notFound();
  const { id } = await params;
  const me = await settingsUser("/admin/fees");
  if (!can(me.permissions, "fees.view")) return <NoAccess />;
  if (!UUID_RE.test(id)) notFound();
  const r = await scall((c) => c.GET("/api/v1/fees/challans/{challan_id}", { params: { path: { challan_id: id } }, cache: "no-store", signal: signal() }));
  if (r.kind !== "ok") return <FeeProblem result={r} />;
  const school = await getCurrentTenant();
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 print:hidden">
        <PageHeader title={t("fd.print.title")} description={t("fd.print.hint")} back={{ href: `/admin/fees/challans/${id}`, label: t("fd.print.back") }} />
        <div className="flex flex-wrap gap-2">
          <PrintButton label={t("fd.print.button")} />
          <Link href={`/admin/fees/challans/${id}`} className={buttonVariants({ variant: "outline" })}>
            {t("fd.print.back")}
          </Link>
        </div>
        <p className="text-sm text-muted-foreground">{t("fd.print.classNote")}</p>
      </div>
      <ChallanPrintSheet challan={r.data} school={school} />
    </div>
  );
}
