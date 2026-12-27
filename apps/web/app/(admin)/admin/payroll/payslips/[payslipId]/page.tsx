import { notFound } from "next/navigation";
import { OfficePayslipPage } from "@/components/payroll/office";
import { one } from "@/lib/parent/views";
import { payrollEnabled } from "@/lib/payroll/flags";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ payslipId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (!isApiMode() || !payrollEnabled(await getCurrentTenant())) notFound();
  const { payslipId } = await params;
  return <OfficePayslipPage payslipId={payslipId} reverse={one((await searchParams).reverse)} />;
}
