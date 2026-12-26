import { notFound } from "next/navigation";
import { MyLeavePage } from "@/components/staff-leave/my-leave-page";
import { one, pageParam } from "@/lib/parent/views";
import { staffLeaveEnabled } from "@/lib/staff-leave/flags";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (!isApiMode() || !staffLeaveEnabled(await getCurrentTenant())) notFound();
  const q = await searchParams;
  return <MyLeavePage base="/teacher/my-leave" page={pageParam(one(q.page))} />;
}
