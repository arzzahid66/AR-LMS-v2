import { notFound } from "next/navigation";
import { examsEnabled } from "@/lib/exams/flags";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";
import { OfficePrintPage } from "@/components/exams/print";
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
  return <OfficePrintPage kind="result-card" examId={examId} student={one((await searchParams).student)} />;
}
