import { notFound } from "next/navigation";
import { StaffLeaveOfficePage } from "@/components/staff-leave/office-page";
import { one } from "@/lib/parent/views";
import { staffLeaveEnabled } from "@/lib/staff-leave/flags";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (!isApiMode() || !staffLeaveEnabled(await getCurrentTenant())) notFound();
  const q = await searchParams;
  return <StaffLeaveOfficePage status={one(q.status)} page={one(q.page)} />;
}
