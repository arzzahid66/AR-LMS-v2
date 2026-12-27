import { notFound } from "next/navigation";
import { AnnouncementDetailPage } from "@/components/announcements/office";
import { announcementsEnabled } from "@/lib/announcements/flags";
import { isUuid } from "@/lib/parent/views";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  if (!isApiMode() || !announcementsEnabled(await getCurrentTenant())) notFound();
  const { id } = await params;
  if (!isUuid(id)) notFound();
  return <AnnouncementDetailPage id={id} />;
}
