import { notFound } from "next/navigation";
import { chatEnabled } from "@/lib/chat/flags";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";
import { ChatShell } from "@/components/chat/bits";
import { NewConversationForm } from "@/components/chat/new-conversation";
import { OfficeTabs } from "@/components/chat/office";
import { requireUser } from "@/lib/auth/api";
import { canManageChat } from "@/lib/chat/rules";
import { PageHeader } from "@/components/school/bits";
import { Card } from "@/components/ui/card";
import { getServerT } from "@/lib/i18n-server";

export default async function Page() {
  if (!isApiMode() || !chatEnabled(await getCurrentTenant())) notFound();
  const t = await getServerT();
  const me = await requireUser("/admin/chat/new");
  if (!canManageChat(me.permissions)) notFound();
  return (
    <div className="flex flex-col gap-4">
      <OfficeTabs active="inbox" />
      <ChatShell wide>
        <PageHeader
          title={t("chat.new")}
          description={t("chat.new.desc")}
          back={{ href: "/admin/chat", label: t("chat.title") }}
        />
        <Card>
          <NewConversationForm />
        </Card>
      </ChatShell>
    </div>
  );
}
