import Link from "next/link";
import { BlockedNotice, ChatEmpty, ChatSelectPrompt, ChatShell, ChatTwoPane, ConversationRow, firstFailure, MessageList, ModerationNotice, QuietNotice, UnreadBadge, officeHoursText } from "@/components/chat/bits";
import { LiveRefresh, MarkRead, ReportForm, SendForm, StartChatButton } from "@/components/chat/forms";
import { ParentChatAlertsHint } from "@/components/parent/api-alerts";
import { ChildSwitch, childName, loadChild } from "@/components/parent/api-shared";
import { PageHeader, Pill } from "@/components/school/bits";
import { LoadProblem } from "@/components/school/server-bits";
import { buttonVariants } from "@/components/ui/button";
import { childContacts, childConversation, childConversations, childMessages, parentGroup, parentGroupMessages, parentGroups, CHAT_PAGE } from "@/lib/chat/data";
import { conversationTitle, isGroup, olderBeforeSeq, sortContacts } from "@/lib/chat/rules";
import { getServerT } from "@/lib/i18n-server";
import { cn } from "@/lib/utils";

/** Parent messages for the selected child: who they can message + their conversations. */
export async function ParentChatPage({ childId, error }: { childId: string | undefined; error: boolean }) {
  const t = await getServerT();
  const { stop, child, items } = await loadChild("/parent/chat", childId);
  if (!child) return stop;
  const [contactsResult, conversationsResult, groupsResult] = await Promise.all([childContacts(child.id), childConversations(child.id), parentGroups()]);
  const header = <PageHeader title={t("chat.title")} description={t("chat.parent.desc", { name: childName(child) })} />;
  if (contactsResult.kind !== "ok" || conversationsResult.kind !== "ok") {
    return (
      <ChatShell>
        {header}
        <ChildSwitch items={items} current={child.id} path="/parent/chat" />
        <LoadProblem result={firstFailure(contactsResult, conversationsResult)!} />
      </ChatShell>
    );
  }
  const { contacts, settings, class_name, section_name } = contactsResult.data;
  const conversations = conversationsResult.data;
  const groups = groupsResult.kind === "ok" ? groupsResult.data : [];
  return (
    <ChatShell wide>
      {header}
      <LiveRefresh />
      <ChildSwitch items={items} current={child.id} path="/parent/chat" />
      <ParentChatAlertsHint />
      <ChatTwoPane
        list={
          <>
      <ModerationNotice />
      {error ? (
        <p role="alert" className="rounded-xl bg-danger px-3 py-2.5 text-sm text-danger-foreground">
          {t("chat.err.start")}
        </p>
      ) : null}
      <QuietNotice settings={settings} />
      <p className="text-sm text-muted-foreground">
        {class_name ? `${t("syl.classLine", { className: class_name, sectionName: section_name ?? "" })} · ` : ""}
        {officeHoursText(t, settings)}
      </p>

      <section className="flex flex-col gap-2">
        <h2 className="text-base font-semibold">{t("chat.contacts")}</h2>
        {contacts.length === 0 ? (
          <ChatEmpty title={t("chat.noContacts")} />
        ) : (
          <ul className="flex flex-col gap-2">
            {sortContacts(contacts).map((contact) => {
              const office = contact.counterparty_type === "office";
              const label = t("chat.open", { name: contact.name });
              const inner = (
                <>
                  <span
                    aria-hidden="true"
                    className="flex size-11 shrink-0 items-center justify-center rounded-full bg-primary bg-[image:var(--primary-gradient)] text-base font-bold text-primary-foreground"
                  >
                    {contact.name.trim().charAt(0).toUpperCase() || "?"}
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="truncate font-semibold">
                        <bdi>{contact.name}</bdi>
                      </span>
                      {contact.is_class_teacher ? <Pill tone="good">{t("chat.classTeacher")}</Pill> : null}
                      {office ? <Pill>{t("chat.kind.office")}</Pill> : null}
                    </span>
                    {/* No subtitle when the pill already says it (class teacher / office). */}
                    {contact.subjects.length > 0 || (!contact.is_class_teacher && !office) ? (
                      <span className="truncate text-sm text-muted-foreground">
                        {contact.subjects.length > 0
                          ? t("chat.subjects", { subjects: contact.subjects.join(", ") })
                          : contact.role_label}
                      </span>
                    ) : null}
                  </span>
                  <UnreadBadge count={contact.unread_count} />
                </>
              );
              return (
                <li key={`${contact.counterparty_type}-${contact.staff_id ?? "office"}`}>
                  {contact.conversation_id ? (
                    <Link
                      href={`/parent/chat/${contact.conversation_id}?child=${child.id}`}
                      prefetch={false}
                      aria-label={label}
                      data-testid="chat-contact"
                      className="flex min-h-11 items-center gap-3 rounded-xl border bg-card p-3.5 shadow-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {inner}
                    </Link>
                  ) : (
                    <div data-testid="chat-contact" className="flex min-h-11 items-center gap-3 rounded-xl border bg-card p-3.5 shadow-sm">
                      {inner}
                      <StartChatButton studentId={child.id} staffId={contact.staff_id} office={office} label={label} />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="text-base font-semibold">{t("chat.conversations")}</h2>
        {conversations.length === 0 ? (
          <ChatEmpty title={t("chat.noConversations")} />
        ) : (
          <ul className="flex flex-col gap-2">
            {conversations.map((conversation) => (
              <li key={conversation.id}>
                <ConversationRow
                  href={`/parent/chat/${conversation.id}?child=${child.id}`}
                  title={conversation.counterparty_name}
                  subtitle={t("chat.about", { student: conversation.student_name })}
                  conversation={conversation}
                />
              </li>
            ))}
          </ul>
        )}
      </section>

      {groups.length > 0 ? (
        <section className="flex flex-col gap-2">
          <h2 className="text-base font-semibold">{t("chat.groupsTitle")}</h2>
          <ul className="flex flex-col gap-2">
            {groups.map((conversation) => (
              <li key={conversation.id}>
                <ConversationRow
                  href={`/parent/chat/${conversation.id}?child=${child.id}`}
                  title={conversationTitle(conversation, "parent")}
                  subtitle={t("chat.group.members", { count: String(conversation.participant_count) })}
                  conversation={conversation}
                />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
          </>
        }
      >
        <ChatSelectPrompt />
      </ChatTwoPane>
    </ChatShell>
  );
}

/** One parent thread: direct (child-anchored) or a group the office
 *  started. Read-on-open, live polling, send, report. */
export async function ParentThreadPage({
  childId,
  conversationId,
  beforeSeq,
}: {
  childId: string | undefined;
  conversationId: string;
  beforeSeq: number | undefined;
}) {
  const t = await getServerT();
  const { stop, child } = await loadChild("/parent/chat", childId);
  if (!child) return stop;
  const [directResult, directMessages, groupResult, groupMessages, contactsResult, listResult, groupsResult] =
    await Promise.all([
      childConversation(child.id, conversationId),
      childMessages(child.id, conversationId, beforeSeq),
      parentGroup(conversationId),
      parentGroupMessages(conversationId, beforeSeq),
      childContacts(child.id),
      childConversations(child.id),
      parentGroups(),
    ]);
  const group = directResult.kind !== "ok" && groupResult.kind === "ok";
  const conversationResult = group ? groupResult : directResult;
  const messagesResult = group ? groupMessages : directMessages;
  if (conversationResult.kind !== "ok" || messagesResult.kind !== "ok") {
    return (
      <ChatShell>
        <LoadProblem result={firstFailure(conversationResult, messagesResult)!} />
      </ChatShell>
    );
  }
  const conversation = conversationResult.data;
  const messages = messagesResult.data;
  const settings = contactsResult.kind === "ok" ? contactsResult.data.settings : null;
  const older = olderBeforeSeq(messages, CHAT_PAGE);
  const hidden: Record<string, string> = group
    ? { conversation_id: conversationId, return_to: `/parent/chat/${conversationId}?child=${child.id}` }
    : { student_id: child.id, conversation_id: conversationId, return_to: `/parent/chat/${conversationId}?child=${child.id}` };
  const directList = listResult.kind === "ok" ? listResult.data : [];
  const groupList = groupsResult.kind === "ok" ? groupsResult.data : [];
  const all = [...groupList, ...directList];
  const list =
    all.length > 0 ? (
      <ul className="flex flex-col gap-2">
        {all.map((item) => (
          <li key={item.id}>
            <ConversationRow
              href={`/parent/chat/${item.id}?child=${child.id}`}
              title={conversationTitle(item, "parent")}
              subtitle={
                isGroup(item)
                  ? t("chat.group.members", { count: String(item.participant_count) })
                  : t("chat.about", { student: item.student_name })
              }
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
          title={conversationTitle(conversation, "parent")}
          description={
            group
              ? t("chat.group.members", { count: String(conversation.participant_count) })
              : t("chat.about", { student: conversation.student_name })
          }
          back={{ href: `/parent/chat?child=${child.id}`, label: t("chat.title") }}
        />
      </div>
      <ModerationNotice />
      <p className="text-xs text-muted-foreground">{t("chat.live")}</p>
      {group ? (
        <MarkRead conversationId={conversationId} group />
      ) : (
        <MarkRead studentId={child.id} conversationId={conversationId} />
      )}
      <LiveRefresh studentId={group ? undefined : child.id} conversationId={conversationId} group={group} />
      {settings && !group ? <QuietNotice settings={settings} /> : null}
      <BlockedNotice conversation={conversation} />
      {older ? (
        <Link
          href={`/parent/chat/${conversationId}?child=${child.id}&before=${older}`}
          className={cn(buttonVariants({ variant: "outline" }), "min-h-11 self-center")}
        >
          {t("chat.loadOlder")}
        </Link>
      ) : null}
      <MessageList messages={messages} viewer="parent" reportHidden={hidden} parent canReport group={group} />
      {conversation.can_send ? (
        <SendForm hidden={hidden} parent group={group} />
      ) : conversation.is_blocked ? null : (
        <p role="status" data-testid="chat-cannot-send" className="rounded-xl bg-warning px-3 py-2.5 text-sm text-warning-foreground">
          {t("chat.cannotSend")}
        </p>
      )}
      <ReportForm hidden={hidden} parent group={group} />
      </ChatTwoPane>
    </ChatShell>
  );
}
