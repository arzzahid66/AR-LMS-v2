import { notFound } from "next/navigation";
import { ParentNamazPage } from "@/components/namaz/parent";
import { parentNamazEnabled } from "@/lib/namaz/flags";
import { one } from "@/lib/parent/views";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (!isApiMode() || !parentNamazEnabled(await getCurrentTenant())) notFound();
  const q = await searchParams;
  return <ParentNamazPage childId={one(q.child)} period={one(q.period)} date={one(q.date)} />;
}
