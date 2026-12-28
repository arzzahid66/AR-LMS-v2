import { notFound } from "next/navigation";
import { chatEnabled } from "@/lib/chat/flags";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";
import { OfficeTabs } from "@/components/chat/office";
import { StaffInboxPage } from "@/components/chat/staff";
import { one } from "@/lib/parent/views";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (!isApiMode() || !chatEnabled(await getCurrentTenant())) notFound();
  const q = await searchParams;
  return (
    <div className="flex flex-col gap-4">
      <OfficeTabs active="inbox" />
      <StaffInboxPage base="/admin/chat" kind="office" office unreadOnly={one(q.unread) === "1"} />
    </div>
  );
}
