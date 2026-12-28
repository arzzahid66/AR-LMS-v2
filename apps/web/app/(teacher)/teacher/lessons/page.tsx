import { notFound } from "next/navigation";
import { LessonsPage } from "@/components/lms/office";
import { lmsEnabled } from "@/lib/lms/flags";
import { one } from "@/lib/parent/views";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (!isApiMode() || !lmsEnabled(await getCurrentTenant())) notFound();
  const q = await searchParams;
  return (
    <LessonsPage
      base="/teacher/lessons"
      query={{ classId: one(q.class), subjectId: one(q.subject), status: one(q.status), mine: one(q.mine), q: one(q.q) }}
    />
  );
}
