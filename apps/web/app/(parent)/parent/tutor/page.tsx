import { notFound } from "next/navigation";
import { ParentTutorPage } from "@/components/aitutor/parent";
import { parentAiTutorEnabled } from "@/lib/aitutor/flags";
import { one } from "@/lib/parent/views";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (!isApiMode() || !parentAiTutorEnabled(await getCurrentTenant())) notFound();
  const q = await searchParams;
  return <ParentTutorPage childId={one(q.child)} />;
}
