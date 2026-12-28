import { notFound } from "next/navigation";
import { chatEnabled } from "@/lib/chat/flags";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";
import { ChatSettingsPage } from "@/components/chat/office";

export default async function Page() {
  if (!isApiMode() || !chatEnabled(await getCurrentTenant())) notFound();
  return <ChatSettingsPage />;
}
