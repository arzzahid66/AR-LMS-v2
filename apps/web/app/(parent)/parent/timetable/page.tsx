import { notFound } from "next/navigation";
import { ParentTimetablePage } from "@/components/timetable/parent";
import { timetableEnabled } from "@/lib/timetable/flags";
import { one } from "@/lib/parent/views";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (!isApiMode() || !timetableEnabled(await getCurrentTenant())) notFound();
  const q = await searchParams;
  return <ParentTimetablePage childId={one(q.child)} />;
}
