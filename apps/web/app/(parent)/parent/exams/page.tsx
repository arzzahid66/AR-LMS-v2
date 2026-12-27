import { notFound } from "next/navigation";
import { examsEnabled } from "@/lib/exams/flags";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";
import { ParentExamsPage } from "@/components/exams/parent";
import { one } from "@/lib/parent/views";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (!isApiMode() || !examsEnabled(await getCurrentTenant())) notFound();
  const q = await searchParams;
  return <ParentExamsPage childId={one(q.child)} />;
}
