import { notFound } from "next/navigation";
import { AnnouncementsInboxPage } from "@/components/announcements/inbox";
import { announcementsEnabled } from "@/lib/announcements/flags";
import { one, pageParam } from "@/lib/parent/views";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (!isApiMode() || !announcementsEnabled(await getCurrentTenant())) notFound();
  const q = await searchParams;
  return <AnnouncementsInboxPage base="/admin/my-announcements" page={pageParam(one(q.page))} />;
}
