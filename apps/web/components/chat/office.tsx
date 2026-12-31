import Link from "next/link";
import { BlockedNotice, ChatEmpty, ChatShell, ConversationRow, firstFailure, FilterPills, MessageList } from "@/components/chat/bits";
import { BlockForm, ResolveForm, SettingsForm } from "@/components/chat/forms";
import { requireUser } from "@/lib/auth/api";
import { PageHeader, Pill } from "@/components/school/bits";
import { LoadProblem } from "@/components/school/server-bits";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { chatReports, chatSettings, moderationConversation, moderationConversations, moderationMessages, CHAT_PAGE } from "@/lib/chat/data";
import { canManageChat, canModerate, conversationTitle, isGroup, olderBeforeSeq } from "@/lib/chat/rules";
import { formatDateTime } from "@/lib/format";
import { getServerLocale, getServerT } from "@/lib/i18n-server";
import { cn } from "@/lib/utils";

// Office extras (chat.manage / chat.moderate): settings, read-only moderation with
// block/unblock, and the reports queue. The API enforces the permissions.

/** Tabs across the office chat screens, only the ones this login may open. */
export async function OfficeTabs({ active }: { active: "inbox" | "moderation" | "reports" | "settings" }) {
  const t = await getServerT();
  const me = await requireUser("/admin/chat");
  const items = [
    ...(canManageChat(me.permissions) ? [{ href: "/admin/chat", label: t("chat.title"), key: "inbox" as const }] : []),
    ...(canModerate(me.permissions)
      ? [
          { href: "/admin/chat/moderation", label: t("chat.moderation"), key: "moderation" as const },
          { href: "/admin/chat/reports", label: t("chat.reports"), key: "reports" as const },
        ]
      : []),
    ...(canManageChat(me.permissions) ? [{ href: "/admin/chat/settings", label: t("chat.settings"), key: "settings" as const }] : []),
  ];
  if (items.length < 2) return null;
  return <FilterPills items={items.map((item) => ({ href: item.href, label: item.label, active: item.key === active }))} />;
}

export async function ChatSettingsPage() {
  const t = await getServerT();
  await requireUser("/admin/chat/settings");
  const result = await chatSettings();
  return (
    <ChatShell>
      <PageHeader title={t("chat.settings")} description={t("chat.settings.desc")} back={{ href: "/admin/chat", label: t("chat.title") }} />
      <OfficeTabs active="settings" />
      {result.kind !== "ok" ? (
        <LoadProblem result={result} />
      ) : (
        <Card>
          <SettingsForm settings={result.data} />
        </Card>
      )}
    </ChatShell>
  );
}

export async function ModerationPage() {
  const t = await getServerT();
  await requireUser("/admin/chat/moderation");
  const result = await moderationConversations();
  return (
    <ChatShell wide>
      <PageHeader title={t("chat.moderation")} description={t("chat.moderation.desc")} />
      <OfficeTabs active="moderation" />
      {result.kind !== "ok" ? (
        <LoadProblem result={result} />
      ) : result.data.length === 0 ? (
        <ChatEmpty title={t("chat.noConversations")} />
      ) : (
        <ul className="flex flex-col gap-2">
          {result.data.map((conversation) => (
            <li key={conversation.id}>
              <ConversationRow
                href={`/admin/chat/moderation/${conversation.id}`}
                title={conversationTitle(conversation, "staff")}
                subtitle={
                  isGroup(conversation)
                    ? t("chat.group.members", { count: String(conversation.participant_count) })
                    : `${t("chat.about", { student: conversation.student_name })} · ${conversation.counterparty_name}`
                }
                conversation={conversation}
              />
            </li>
          ))}
        </ul>
      )}
    </ChatShell>
  );
}

export async function ModerationThreadPage({ conversationId, beforeSeq }: { conversationId: string; beforeSeq: number | undefined }) {
  const t = await getServerT();
  await requireUser("/admin/chat/moderation");
  const [conversationResult, messagesResult] = await Promise.all([
    moderationConversation(conversationId),
    moderationMessages(conversationId, beforeSeq),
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
  const older = olderBeforeSeq(messages, CHAT_PAGE);
  return (
    <ChatShell>
      <PageHeader
        title={
          isGroup(conversation)
            ? conversationTitle(conversation, "staff")
            : t("chat.parentOf", { parent: conversation.parent_name, student: conversation.student_name })
        }
        description={
          isGroup(conversation)
            ? t("chat.group.members", { count: String(conversation.participant_count) })
            : `${conversation.counterparty_name} · ${t(conversation.counterparty_type === "office" ? "chat.kind.office" : "chat.kind.teacher")}`
        }
        back={{ href: "/admin/chat/moderation", label: t("chat.moderation") }}
      />
      <p role="status" className="rounded-xl bg-muted px-3 py-2.5 text-sm">
        {t("chat.readOnly")}
      </p>
      {conversation.open_report_count > 0 ? (
        <p>
          <Pill tone="warn">{conversation.open_report_count === 1 ? t("chat.reports.openCountOne") : t("chat.reports.openCount", { count: String(conversation.open_report_count) })}</Pill>
        </p>
      ) : null}
      <BlockedNotice conversation={conversation} />
      {older ? (
        <Link
          href={`/admin/chat/moderation/${conversationId}?before=${older}`}
          className={cn(buttonVariants({ variant: "outline" }), "min-h-11 self-center")}
        >
          {t("chat.loadOlder")}
        </Link>
      ) : null}
      <MessageList messages={messages} viewer={null} reportHidden={{}} parent={false} canReport={false} />
      <Card>
        <CardTitle>{t(conversation.is_blocked ? "chat.unblock" : "chat.block")}</CardTitle>
        <div className="mt-3">
          <BlockForm
            hidden={{ conversation_id: conversationId, return_to: `/admin/chat/moderation/${conversationId}` }}
            blocked={conversation.is_blocked}
          />
        </div>
      </Card>
    </ChatShell>
  );
}

export async function ReportsPage({ status, resolvedNotice }: { status: "open" | "resolved"; resolvedNotice?: boolean }) {
  const t = await getServerT();
  const locale = await getServerLocale();
  await requireUser("/admin/chat/reports");
  const result = await chatReports(status);
  return (
    <ChatShell wide>
      <PageHeader title={t("chat.reports")} description={t("chat.reports.desc")} />
      <OfficeTabs active="reports" />
      {resolvedNotice ? (
        <p role="status" className="rounded-md bg-success px-3 py-2 text-sm text-success-foreground">
          {t("chat.reports.resolvedDone")}
        </p>
      ) : null}
      <FilterPills
        items={[
          { href: "/admin/chat/reports", label: t("chat.reports.open"), active: status === "open" },
          { href: "/admin/chat/reports?status=resolved", label: t("chat.reports.resolved"), active: status === "resolved" },
        ]}
      />
      {result.kind !== "ok" ? (
        <LoadProblem result={result} />
      ) : result.data.length === 0 ? (
        <ChatEmpty title={t("chat.reports.none")} />
      ) : (
        <ul className="flex flex-col gap-3">
          {result.data.map((report) => (
            <li key={report.id}>
              <Card data-testid="chat-report-card" className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <CardTitle>{t("chat.reports.about", { student: report.student_name })}</CardTitle>
                  <Pill tone={report.status === "open" ? "warn" : "good"}>
                    {t(report.status === "open" ? "chat.reports.open" : "chat.reports.resolved")}
                  </Pill>
                </div>
                <CardDescription className="mt-0">{formatDateTime(report.created_at, locale)}</CardDescription>
                <p className="whitespace-pre-wrap break-words text-base">
                  <bdi>{report.reason}</bdi>
                </p>
                {report.resolution_note ? (
                  <p className="text-sm text-muted-foreground">{t("chat.reports.resolution", { note: report.resolution_note })}</p>
                ) : null}
                <Link
                  href={`/admin/chat/moderation/${report.conversation_id}`}
                  prefetch={false}
                  className={cn(buttonVariants({ variant: "outline" }), "min-h-11 self-start")}
                >
                  {t("chat.reports.viewThread")}
                </Link>
                {report.status === "open" ? <ResolveForm reportId={report.id} /> : null}
              </Card>
            </li>
          ))}
        </ul>
      )}
    </ChatShell>
  );
}
