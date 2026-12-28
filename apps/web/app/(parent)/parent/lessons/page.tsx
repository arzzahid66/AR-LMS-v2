import { notFound } from "next/navigation";
import { ParentLessonsPage } from "@/components/lms/parent";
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
  return <ParentLessonsPage childId={one(q.child)} />;
}
