import Link from "next/link";
import { BlockedNotice, ChatEmpty, ChatSelectPrompt, ChatShell, ChatTwoPane, ConversationRow, firstFailure, FilterPills, MessageList, ModerationNotice, QuietNotice, officeHoursText } from "@/components/chat/bits";
import { LiveRefresh, MarkRead, ReportForm, SendForm } from "@/components/chat/forms";
import { ParticipantsManager } from "@/components/chat/new-conversation";
import { StaffChatAlertsHint } from "@/components/staff/api-alerts";
import { requireUser } from "@/lib/auth/api";
import { PageHeader } from "@/components/school/bits";
import { LoadProblem } from "@/components/school/server-bits";
import { buttonVariants } from "@/components/ui/button";
import { chatParticipants, chatSettings, staffConversation, staffConversations, staffMessages, CHAT_PAGE } from "@/lib/chat/data";
import { canManageChat, conversationTitle, isGroup, olderBeforeSeq, type ChatConversation } from "@/lib/chat/rules";
import { type Translate } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { getServerT } from "@/lib/i18n-server";

// Staff inbox + thread, shared by the teacher area (/teacher/chat), the admin area
// (/admin/my-chat for chat.view, /admin/chat for the office). `kind` narrows the
// office inbox to office threads; a teacher's own inbox is unfiltered (the API
// already scopes it to their conversations).

function rowTitle(c: ChatConversation): string {
  return conversationTitle(c, "staff");
}
function rowSubtitle(t: Translate, c: ChatConversation): string {
  if (!isGroup(c)) return t("chat.about", { student: c.student_name });
  const where = c.class_name ? `${c.class_name}${c.section_name ? ` ${c.section_name}` : ""} · ` : "";
  return `${where}${t("chat.group.members", { count: String(c.participant_count) })}`;
}

export async function StaffInboxPage({
  base,
  kind,
  unreadOnly,
  office,
}: {
  base: "/teacher/chat" | "/admin/my-chat" | "/admin/chat";
  kind?: "office";
  unreadOnly: boolean;
  office?: boolean;
}) {
  const t = await getServerT();
  const me = await requireUser(base);
  const [result, settingsResult] = await Promise.all([staffConversations(kind, unreadOnly), chatSettings()]);
  const header = (
    <PageHeader title={t("chat.title")} description={t(office ? "chat.office.desc" : "chat.staff.desc")} />
  );
  if (result.kind !== "ok") {
    return (
      <ChatShell wide>
        {header}
        <LoadProblem result={result} />
      </ChatShell>
    );
  }
  const settings = settingsResult.kind === "ok" ? settingsResult.data : null;
  return (
    <ChatShell wide>
      {header}
      <StaffChatAlertsHint base={base} />
      <LiveRefresh />
      <ChatTwoPane
        list={
          <>
            {office && canManageChat(me.permissions) ? (
              <Link
                href="/admin/chat/new"
                prefetch={false}
                data-testid="chat-new-button"
                className={cn(buttonVariants(), "min-h-11 w-full justify-center")}
              >
                {t("chat.new")}
              </Link>
            ) : null}
            <ModerationNotice />
            {settings ? <QuietNotice settings={settings} /> : null}
            {settings ? <p className="text-sm text-muted-foreground">{officeHoursText(t, settings)}</p> : null}
            <FilterPills
              items={[
                { href: base, label: t("chat.all"), active: !unreadOnly },
                { href: `${base}?unread=1`, label: t("chat.unreadOnly"), active: unreadOnly },
              ]}
            />
            {result.data.length === 0 ? (
              <ChatEmpty title={t(unreadOnly ? "chat.noUnread" : "chat.noConversations")} hint={unreadOnly ? undefined : t("chat.noConversationsHint")} />
            ) : (
              <ul className="flex flex-col gap-2">
                {result.data.map((conversation) => (
                  <li key={conversation.id}>
                    <ConversationRow
                      href={`${base}/${conversation.id}`}
                      title={rowTitle(conversation)}
                      subtitle={rowSubtitle(t, conversation)}
                      conversation={conversation}
                    />
                  </li>
                ))}
              </ul>
            )}
          </>
        }
      >
        <ChatSelectPrompt />
      </ChatTwoPane>
    </ChatShell>
  );
}

export async function StaffThreadPage({
  base,
  conversationId,
  beforeSeq,
}: {
  base: "/teacher/chat" | "/admin/my-chat" | "/admin/chat";
  conversationId: string;
  beforeSeq: number | undefined;
}) {
  const t = await getServerT();
  const me = await requireUser(base);
  const [conversationResult, messagesResult, settingsResult, listResult] = await Promise.all([
    staffConversation(conversationId),
    staffMessages(conversationId, beforeSeq),
    chatSettings(),
    // Desktop list pane only; a failed list read never blocks the thread.
    staffConversations(base === "/admin/chat" ? "office" : undefined, false),
  ]);
  if (conversationResult.kind !== "ok" || messagesResult.kind !== "ok") {
    return (
      <ChatShell>
        <LoadProblem result={firstFailure(conversationResult, messagesResult)!} />
      </ChatShell>
    );
  }
  const conversation = conversationResult.data;
  const messages = messagesResult.data;
  const settings = settingsResult.kind === "ok" ? settingsResult.data : null;
  const older = olderBeforeSeq(messages, CHAT_PAGE);
  const hidden = { conversation_id: conversationId, return_to: `${base}/${conversationId}` };
  const group = isGroup(conversation);
  const participantsResult =
    group && base === "/admin/chat" && canManageChat(me.permissions)
      ? await chatParticipants(conversationId)
      : null;
  const list =
    listResult.kind === "ok" && listResult.data.length > 0 ? (
      <ul className="flex flex-col gap-2">
        {listResult.data.map((item) => (
          <li key={item.id}>
            <ConversationRow
              href={`${base}/${item.id}`}
              title={rowTitle(item)}
              subtitle={rowSubtitle(t, item)}
              conversation={item}
              active={item.id === conversationId}
            />
          </li>
        ))}
      </ul>
    ) : (
      <ChatEmpty title={t("chat.noConversations")} />
    );
  return (
    <ChatShell wide>
      <ChatTwoPane list={list} hideListOnMobile>
      <div className="[&>div>a]:lg:hidden">
        <PageHeader
          title={rowTitle(conversation)}
          description={rowSubtitle(t, conversation)}
          back={{ href: base, label: t("chat.title") }}
        />
      </div>
      <ModerationNotice />
      <p className="text-xs text-muted-foreground">{t("chat.live")}</p>
      <MarkRead conversationId={conversationId} />
      <LiveRefresh conversationId={conversationId} />
      {settings && !group ? <QuietNotice settings={settings} /> : null}
      <BlockedNotice conversation={conversation} />
      {older ? (
        <Link href={`${base}/${conversationId}?before=${older}`} className={cn(buttonVariants({ variant: "outline" }), "min-h-11 self-center")}>
          {t("chat.loadOlder")}
        </Link>
      ) : null}
      <MessageList
        messages={messages}
        viewer={group ? (conversation.my_kind ?? "office") : conversation.counterparty_type === "group" ? "office" : conversation.counterparty_type}
        reportHidden={hidden}
        parent={false}
        canReport
        group={false}
      />
      {conversation.can_send ? (
        <SendForm hidden={hidden} parent={false} />
      ) : conversation.is_blocked ? null : (
        <p role="status" data-testid="chat-cannot-send" className="rounded-xl bg-warning px-3 py-2.5 text-sm text-warning-foreground">
          {t("chat.cannotSendStaff")}
        </p>
      )}
      {participantsResult?.kind === "ok" ? (
        <ParticipantsManager conversationId={conversationId} participants={participantsResult.data} />
      ) : null}
      <ReportForm hidden={hidden} parent={false} />
      </ChatTwoPane>
    </ChatShell>
  );
}
