import { notFound } from "next/navigation";
import { TimetablePrintPage } from "@/components/timetable/print";
import { timetableEnabled } from "@/lib/timetable/flags";
import { one } from "@/lib/parent/views";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (!isApiMode() || !timetableEnabled(await getCurrentTenant())) notFound();
  const q = await searchParams;
  return <TimetablePrintPage section={one(q.section)} />;
}
