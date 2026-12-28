import { notFound } from "next/navigation";
import { ParentSyllabusPage } from "@/components/syllabus/parent";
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
  return <ParentSyllabusPage childId={one(q.child)} />;
}
