import { notFound } from "next/navigation";
import { OfficeAnnouncementsPage } from "@/components/announcements/office";
import { announcementsEnabled } from "@/lib/announcements/flags";
import { one } from "@/lib/parent/views";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (!isApiMode() || !announcementsEnabled(await getCurrentTenant())) notFound();
  const q = await searchParams;
  return <OfficeAnnouncementsPage audience={one(q.audience)} branch={one(q.branch)} page={one(q.page)} />;
}
