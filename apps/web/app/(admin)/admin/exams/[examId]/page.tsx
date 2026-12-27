import { notFound } from "next/navigation";
import { examsEnabled } from "@/lib/exams/flags";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";
import { OfficeExamPage } from "@/components/exams/office";
import { one } from "@/lib/parent/views";

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ examId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (!isApiMode() || !examsEnabled(await getCurrentTenant())) notFound();
  const { examId } = await params;
  const q = await searchParams;
  return (
    <OfficeExamPage
      examId={examId}
      edit={one(q.edit)}
      add={one(q.add)}
      editPaper={one(q.editPaper)}
      section={one(q.section)}
    />
  );
}
