import { notFound } from "next/navigation";
import { OfficePayrollPage } from "@/components/payroll/office";
import { one } from "@/lib/parent/views";
import { payrollEnabled } from "@/lib/payroll/flags";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (!isApiMode() || !payrollEnabled(await getCurrentTenant())) notFound();
  const q = await searchParams;
  return (
    <OfficePayrollPage
      query={{
        period: one(q.period),
        branch: one(q.branch),
        structure: one(q.structure),
        expense: one(q.expense),
        category: one(q.category),
        decide: one(q.decide),
        decision: one(q.decision),
      }}
    />
  );
}
