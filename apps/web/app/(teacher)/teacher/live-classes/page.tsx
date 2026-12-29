import { notFound } from "next/navigation";
import { LiveClassesPage } from "@/components/lms/live-office";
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
  return (
    <LiveClassesPage
      base="/teacher/live-classes"
      query={{
        sectionId: one(q.section),
        subjectId: one(q.subject),
        status: one(q.status),
        attendanceId: one(q.attendance),
      }}
    />
  );
}
