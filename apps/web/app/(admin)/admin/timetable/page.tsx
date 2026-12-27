import { notFound } from "next/navigation";
import { OfficeTimetablePage } from "@/components/timetable/office";
import { timetableEnabled } from "@/lib/timetable/flags";
import { one } from "@/lib/parent/views";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (!isApiMode() || !timetableEnabled(await getCurrentTenant())) notFound();
  const q = await searchParams;
  return <OfficeTimetablePage section={one(q.section)} day={one(q.day)} edit={one(q.edit)} add={one(q.add)} />;
}
