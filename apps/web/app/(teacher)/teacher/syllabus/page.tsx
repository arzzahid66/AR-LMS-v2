import { notFound } from "next/navigation";
import { SyllabusPage } from "@/components/syllabus/office";
import { one } from "@/lib/parent/views";
import { syllabusEnabled } from "@/lib/syllabus/flags";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (!isApiMode() || !syllabusEnabled(await getCurrentTenant())) notFound();
  const q = await searchParams;
  return (
    <SyllabusPage
      base="/teacher/syllabus"
      query={{ classId: one(q.class), subjectId: one(q.subject), sectionId: one(q.section) }}
    />
  );
}
