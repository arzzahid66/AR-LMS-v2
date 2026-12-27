import { notFound } from "next/navigation";
import { examsEnabled } from "@/lib/exams/flags";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";
import { TeacherExamPage } from "@/components/exams/teacher";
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
  return <TeacherExamPage base="/admin/my-exams" examId={examId} section={one((await searchParams).section)} />;
}
