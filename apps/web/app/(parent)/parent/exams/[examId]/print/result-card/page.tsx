import { notFound } from "next/navigation";
import { examsEnabled } from "@/lib/exams/flags";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";
import { ParentPrintPage } from "@/components/exams/print";
import { loadChild } from "@/components/parent/api-shared";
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
  const { stop, child } = await loadChild(`/parent/exams/${examId}`, one((await searchParams).child));
  if (!child) return stop;
  return <ParentPrintPage kind="result-card" childId={child.id} examId={examId} />;
}
