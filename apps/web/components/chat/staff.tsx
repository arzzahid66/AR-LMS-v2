import Link from "next/link";
import { BlockedNotice, ChatEmpty, ChatSelectPrompt, ChatShell, ChatTwoPane, ConversationRow, firstFailure, FilterPills, MessageList, ModerationNotice, QuietNotice, officeHoursText } from "@/components/chat/bits";
import { MarkRead, ReportForm, SendForm } from "@/components/chat/forms";
import { requireUser } from "@/lib/auth/api";
import { LoadProblem, PageHeader } from "@/components/school/bits";
import { buttonVariants } from "@/components/ui/button";
import { chatSettings, staffConversation, staffConversations, staffMessages, CHAT_PAGE } from "@/lib/chat/data";
import { olderBeforeSeq } from "@/lib/chat/rules";
import { getT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

// Staff inbox + thread, shared by the teacher area (/teacher/chat), the admin area
// (/admin/my-chat for chat.view, /admin/chat for the office). `kind` narrows the
// office inbox to office threads; a teacher's own inbox is unfiltered (the API
// already scopes it to their conversations).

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
  const t = getT();
  await requireUser(base);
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
      <ChatTwoPane
        list={
          <>
            <ModerationNotice />
            {settings ? <QuietNotice settings={settings} /> : null}
            {settings ? <p className="text-sm text-muted-foreground">{officeHoursText(settings)}</p> : null}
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
                      title={conversation.parent_name}
                      subtitle={t("chat.about", { student: conversation.student_name })}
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
  const t = getT();
  await requireUser(base);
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
  const list =
    listResult.kind === "ok" && listResult.data.length > 0 ? (
      <ul className="flex flex-col gap-2">
        {listResult.data.map((item) => (
          <li key={item.id}>
            <ConversationRow
              href={`${base}/${item.id}`}
              title={item.parent_name}
              subtitle={t("chat.about", { student: item.student_name })}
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
          title={conversation.parent_name}
          description={t("chat.about", { student: conversation.student_name })}
          back={{ href: base, label: t("chat.title") }}
        />
      </div>
      <ModerationNotice />
      <MarkRead conversationId={conversationId} />
      {settings ? <QuietNotice settings={settings} /> : null}
      <BlockedNotice conversation={conversation} />
      {older ? (
        <Link href={`${base}/${conversationId}?before=${older}`} className={cn(buttonVariants({ variant: "outline" }), "min-h-11 self-center")}>
          {t("chat.loadOlder")}
        </Link>
      ) : null}
      <MessageList
        messages={messages}
        viewer={conversation.counterparty_type}
        reportHidden={hidden}
        parent={false}
        canReport
      />
      {conversation.can_send ? (
        <SendForm hidden={hidden} parent={false} />
      ) : conversation.is_blocked ? null : (
        <p role="status" data-testid="chat-cannot-send" className="rounded-xl bg-warning px-3 py-2.5 text-sm text-warning-foreground">
          {t("chat.cannotSendStaff")}
        </p>
      )}
      <ReportForm hidden={hidden} parent={false} />
      </ChatTwoPane>
    </ChatShell>
  );
}
