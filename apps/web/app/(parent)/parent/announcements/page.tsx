import { notFound } from "next/navigation";
import { ParentAnnouncementsPage } from "@/components/announcements/parent";
import { announcementsEnabled } from "@/lib/announcements/flags";
import { one, pageParam } from "@/lib/parent/views";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (!isApiMode() || !announcementsEnabled(await getCurrentTenant())) notFound();
  const q = await searchParams;
  return <ParentAnnouncementsPage childId={one(q.child)} page={pageParam(one(q.page))} />;
}
