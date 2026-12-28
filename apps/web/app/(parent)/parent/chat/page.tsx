import { notFound } from "next/navigation";
import { parentChatEnabled } from "@/lib/chat/flags";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";
import { ParentChatPage } from "@/components/chat/parent";
import { one } from "@/lib/parent/views";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (!isApiMode() || !parentChatEnabled(await getCurrentTenant())) notFound();
  const q = await searchParams;
  return <ParentChatPage childId={one(q.child)} error={one(q.error) === "1"} />;
}
