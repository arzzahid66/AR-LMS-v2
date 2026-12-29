import { notFound } from "next/navigation";
import { ParentLiveClassesPage } from "@/components/lms/live-parent";
import { liveClassesEnabled } from "@/lib/lms/flags";
import { one } from "@/lib/parent/views";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (!isApiMode() || !liveClassesEnabled(await getCurrentTenant())) notFound();
  const q = await searchParams;
  return <ParentLiveClassesPage childId={one(q.child)} />;
}
