import { notFound } from "next/navigation";
import { MyPayslipsPage } from "@/components/payroll/my";
import { payrollEnabled } from "@/lib/payroll/flags";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";

export default async function Page() {
  if (!isApiMode() || !payrollEnabled(await getCurrentTenant())) notFound();
  return <MyPayslipsPage base="/admin/my-payslips" />;
}
