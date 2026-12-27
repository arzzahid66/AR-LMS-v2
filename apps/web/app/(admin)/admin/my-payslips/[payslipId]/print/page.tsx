import { notFound } from "next/navigation";
import { MyPayslipPrintPage } from "@/components/payroll/print";
import { payrollEnabled } from "@/lib/payroll/flags";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";

export default async function Page({ params }: { params: Promise<{ payslipId: string }> }) {
  if (!isApiMode() || !payrollEnabled(await getCurrentTenant())) notFound();
  const { payslipId } = await params;
  return <MyPayslipPrintPage base="/admin/my-payslips" payslipId={payslipId} />;
}
