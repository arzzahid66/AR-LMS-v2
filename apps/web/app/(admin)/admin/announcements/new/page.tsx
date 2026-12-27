import { notFound } from "next/navigation";
import { NewAnnouncementPage } from "@/components/announcements/office";
import { announcementsEnabled } from "@/lib/announcements/flags";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";

export default async function Page() {
  if (!isApiMode() || !announcementsEnabled(await getCurrentTenant())) notFound();
  return <NewAnnouncementPage />;
}
