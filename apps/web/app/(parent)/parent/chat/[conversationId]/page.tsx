import { notFound } from "next/navigation";
import { parentChatEnabled } from "@/lib/chat/flags";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";
import { ParentThreadPage } from "@/components/chat/parent";
import { isChatId } from "@/lib/chat/rules";
import { one } from "@/lib/parent/views";

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ conversationId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (!isApiMode() || !parentChatEnabled(await getCurrentTenant())) notFound();
  const { conversationId } = await params;
  if (!isChatId(conversationId)) notFound();
  const q = await searchParams;
  const before = Number(one(q.before));
  const beforeSeq = Number.isInteger(before) && before > 1 ? before : undefined;
  return <ParentThreadPage childId={one(q.child)} conversationId={conversationId} beforeSeq={beforeSeq} />;
}
