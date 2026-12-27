import { notFound } from "next/navigation";
import { examsEnabled } from "@/lib/exams/flags";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";
import { ParentExamPage } from "@/components/exams/parent";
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
  return <ParentExamPage childId={one((await searchParams).child)} examId={examId} />;
}
