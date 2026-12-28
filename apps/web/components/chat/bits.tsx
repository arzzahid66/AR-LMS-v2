import Link from "next/link";
import type { ReactNode } from "react";
import { ReportForm } from "@/components/chat/forms";
import { Pill } from "@/components/school/bits";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import {
  badgeText,
  groupMessagesByDay,
  shortTime,
  type ChatConversation,
  type ChatMessage,
  type ChatSettings,
  type SenderKind,
} from "@/lib/chat/rules";
import { formatDateTime, formatLongDate } from "@/lib/format";
import { getT } from "@/lib/i18n";
import type { SResult } from "@/lib/school/api";
import { cn } from "@/lib/utils";

// Shared chat pieces (server-rendered): unread pill, quiet/blocked notices, the
// conversation row and the message thread. School colours come from the shell theme.

export function UnreadBadge({ count }: { count: number }) {
  const text = badgeText(count);
  if (!text) return null;
  return (
    <span
      data-testid="chat-unread-badge"
      aria-label={getT()("chat.unread", { count: String(count) })}
      className="inline-flex min-h-6 min-w-6 shrink-0 items-center justify-center rounded-full bg-primary px-1.5 text-xs font-bold text-primary-foreground"
    >
      {text}
    </span>
  );
}

const SHORT_DAY_KEYS = [
  "chat.day.short.mon",
  "chat.day.short.tue",
  "chat.day.short.wed",
  "chat.day.short.thu",
  "chat.day.short.fri",
  "chat.day.short.sat",
  "chat.day.short.sun",
] as const;

export function officeHoursText(settings: ChatSettings): string {
  const t = getT();
  const days = settings.office_days.map((d) => t(SHORT_DAY_KEYS[d - 1])).join(", ");
  return t("chat.officeHours", { days, start: shortTime(settings.office_start), end: shortTime(settings.office_end) });
}

/** Outside office hours: sending still works, alerts wait for the next opening. */
export function QuietNotice({ settings }: { settings: ChatSettings }) {
  const t = getT();
  if (!settings.quiet_now) return null;
  return (
    <p role="status" data-testid="chat-quiet-notice" className="rounded-xl bg-warning px-3 py-2.5 text-sm text-warning-foreground">
      {t("chat.quiet", {
        when: settings.next_open_at ? t("chat.quietWhen", { when: formatDateTime(settings.next_open_at) }) : "",
      })}
    </p>
  );
}

/** Plain disclosure on every party screen: moderation can read threads
 *  for safety, so nobody is surprised by it (security S7). */
export function ModerationNotice() {
  return (
    <p role="note" data-testid="chat-moderation-notice" className="text-sm text-muted-foreground">
      {getT()("chat.moderationNotice")}
    </p>
  );
}

export function BlockedNotice({ conversation }: { conversation: ChatConversation }) {
  const t = getT();
  if (!conversation.is_blocked) return null;
  return (
    <div role="alert" data-testid="chat-blocked-notice" className="rounded-xl bg-danger px-3 py-2.5 text-sm text-danger-foreground">
      <p className="font-medium">{t("chat.blocked")}</p>
      {conversation.blocked_reason ? <p>{t("chat.blockedReason", { reason: conversation.blocked_reason })}</p> : null}
    </div>
  );
}

export function ChatEmpty({ title, hint }: { title: string; hint?: string }) {
  return (
    <Card>
      <CardTitle>{title}</CardTitle>
      {hint ? <CardDescription>{hint}</CardDescription> : null}
    </Card>
  );
}

export function ChatSkeleton() {
  return (
    <div aria-busy="true" className="flex max-w-2xl flex-col gap-3">
      {[0, 1, 2].map((i) => (
        <div key={i} className="h-20 animate-pulse rounded-xl border bg-muted" />
      ))}
    </div>
  );
}

/** One conversation in a list. `title`/`subtitle` differ per side (parent vs staff). */
export function ConversationRow({
  href,
  title,
  subtitle,
  conversation,
}: {
  href: string;
  title: string;
  subtitle: string;
  conversation: ChatConversation;
}) {
  const t = getT();
  return (
    <Link
      href={href}
      prefetch={false}
      data-testid="chat-conversation-row"
      className="flex min-h-11 items-center gap-3 rounded-xl border bg-card p-3.5 text-card-foreground shadow-sm transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span
        aria-hidden="true"
        className="flex size-11 shrink-0 items-center justify-center rounded-full bg-primary bg-[image:var(--primary-gradient)] text-base font-bold text-primary-foreground"
      >
        {title.trim().charAt(0).toUpperCase() || "?"}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex flex-wrap items-center gap-2">
          <span className={cn("truncate", conversation.unread_count > 0 ? "font-bold" : "font-semibold")}>
            <bdi>{title}</bdi>
          </span>
          <Pill>{t(conversation.counterparty_type === "office" ? "chat.kind.office" : "chat.kind.teacher")}</Pill>
          {conversation.is_blocked ? <Pill tone="warn">{t("chat.block")}</Pill> : null}
          {/* Open-report count: the API only fills it for moderators (S5). */}
          {conversation.open_report_count > 0 ? (
            <Pill tone="warn">{conversation.open_report_count === 1 ? t("chat.reports.openCountOne") : t("chat.reports.openCount", { count: String(conversation.open_report_count) })}</Pill>
          ) : null}
        </span>
        <span className="truncate text-sm text-muted-foreground">
          <bdi>{subtitle}</bdi>
        </span>
        {conversation.last_message_body ? (
          <span className={cn("line-clamp-1 text-sm", conversation.unread_count > 0 ? "font-medium" : "text-muted-foreground")}>
            <bdi>{conversation.last_message_body}</bdi>
          </span>
        ) : null}
        {conversation.last_message_at ? (
          <span className="text-xs text-muted-foreground">{formatDateTime(conversation.last_message_at)}</span>
        ) : null}
      </span>
      <UnreadBadge count={conversation.unread_count} />
    </Link>
  );
}

/** The thread: day groups, own messages on the school-colour side, read receipts,
 *  and a per-message report for the other side's messages. */
export function MessageList({
  messages,
  viewer,
  reportHidden,
  parent,
  canReport,
}: {
  messages: readonly ChatMessage[];
  /** Which sender kind is "me" (moderation passes null: nobody is me). */
  viewer: SenderKind | null;
  reportHidden: Record<string, string>;
  parent: boolean;
  canReport: boolean;
}) {
  const t = getT();
  if (messages.length === 0) return <ChatEmpty title={t("chat.noMessages")} />;
  return (
    <div className="flex flex-col gap-4" data-testid="chat-thread">
      {groupMessagesByDay(messages).map((group) => (
        <section key={group.day} className="flex flex-col gap-2">
          <h2 className="text-center text-xs font-semibold text-muted-foreground">{formatLongDate(group.day)}</h2>
          <ul className="flex flex-col gap-2">
            {group.items.map((message) => {
              const mine = viewer !== null && message.sender_kind === viewer;
              return (
                <li key={message.id} className={cn("flex flex-col gap-1", mine ? "items-end" : "items-start")}>
                  <div
                    className={cn(
                      "max-w-[85%] rounded-2xl px-3.5 py-2.5 shadow-sm sm:max-w-[75%]",
                      mine
                        ? "rounded-br-md bg-primary bg-[image:var(--primary-gradient)] text-primary-foreground"
                        : "rounded-bl-md border bg-card text-card-foreground",
                    )}
                  >
                    {!mine ? (
                      <p className="text-xs font-semibold text-muted-foreground">
                        <bdi>{message.sender_name}</bdi>
                      </p>
                    ) : null}
                    <p className="whitespace-pre-wrap break-words text-base leading-relaxed">
                      <bdi>{message.body}</bdi>
                    </p>
                    <p className={cn("mt-1 text-right text-[11px]", mine ? "opacity-85" : "text-muted-foreground")}>
                      {formatDateTime(message.created_at)}
                      {mine && message.read_by_other ? ` · ${t("chat.seen")}` : ""}
                    </p>
                  </div>
                  {canReport && !mine ? (
                    <div className="w-full max-w-[85%] sm:max-w-[75%]">
                      <ReportForm hidden={reportHidden} parent={parent} messageId={message.id} />
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** Filter pills (All / Unread only, Open / Resolved): links, 44px targets. */
export function FilterPills({ items }: { items: { href: string; label: string; active: boolean }[] }) {
  return (
    <nav aria-label={getT()("chat.unreadOnly")} className="flex flex-wrap gap-2">
      {items.map((item) => (
        <Link
          key={item.href}
          href={item.href}
          aria-current={item.active ? "true" : undefined}
          className={cn(
            "flex min-h-11 items-center rounded-full border px-4 text-sm font-semibold",
            item.active ? "border-primary bg-primary text-primary-foreground" : "bg-background hover:bg-muted",
          )}
        >
          {item.label}
        </Link>
      ))}
    </nav>
  );
}

export function ChatShell({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  return <div className={cn("flex flex-col gap-4 [overflow-wrap:anywhere]", wide ? "max-w-3xl" : "max-w-2xl")}>{children}</div>;
}

/** The first failed read of a pair, for LoadProblem (keeps the narrowing honest). */
export function firstFailure(...results: SResult<unknown>[]): Exclude<SResult<unknown>, { kind: "ok" }> | null {
  for (const result of results) if (result.kind !== "ok") return result;
  return null;
}
