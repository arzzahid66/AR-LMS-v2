import { notFound } from "next/navigation";
import { MyPayslipPage } from "@/components/payroll/my";
import { payrollEnabled } from "@/lib/payroll/flags";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";

export default async function Page({ params }: { params: Promise<{ payslipId: string }> }) {
  if (!isApiMode() || !payrollEnabled(await getCurrentTenant())) notFound();
  const { payslipId } = await params;
  return <MyPayslipPage base="/admin/my-payslips" payslipId={payslipId} />;
}
