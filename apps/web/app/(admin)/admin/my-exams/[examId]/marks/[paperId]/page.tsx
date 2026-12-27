import { notFound } from "next/navigation";
import { examsEnabled } from "@/lib/exams/flags";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";
import { MarksPage } from "@/components/exams/marks";

export default async function Page({ params }: { params: Promise<{ examId: string; paperId: string }> }) {
  if (!isApiMode() || !examsEnabled(await getCurrentTenant())) notFound();
  const { examId, paperId } = await params;
  return <MarksPage base="/admin/my-exams" examId={examId} paperId={paperId} />;
}
