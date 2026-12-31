import Link from "next/link";
import type { ReactNode } from "react";
import { ReportForm } from "@/components/chat/forms";
import { Pill } from "@/components/school/bits";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import {
  badgeText,
  groupKindKey,
  groupMessagesByDay,
  isGroup,
  shortTime,
  type ChatConversation,
  type ChatMessage,
  type ChatSettings,
  type SenderKind,
} from "@/lib/chat/rules";
import { formatDateTime, formatLongDate } from "@/lib/format";
import { type Translate } from "@/lib/i18n";
import type { SResult } from "@/lib/school/api";
import { cn } from "@/lib/utils";
import { getServerLocale, getServerT } from "@/lib/i18n-server";

// Shared chat pieces (server-rendered): unread pill, quiet/blocked notices, the
// conversation row and the message thread. School colours come from the shell theme.

export async function UnreadBadge({ count }: { count: number }) {
  const text = badgeText(count);
  if (!text) return null;
  return (
    <span
      data-testid="chat-unread-badge"
      aria-label={(await getServerT())("chat.unread", { count: String(count) })}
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

export function officeHoursText(t: Translate, settings: ChatSettings): string {
  const days = settings.office_days.map((d) => t(SHORT_DAY_KEYS[d - 1])).join(", ");
  return t("chat.officeHours", { days, start: shortTime(settings.office_start), end: shortTime(settings.office_end) });
}

/** Outside office hours: sending still works, alerts wait for the next opening. */
export async function QuietNotice({ settings }: { settings: ChatSettings }) {
  const t = await getServerT();
  const locale = await getServerLocale();
  if (!settings.quiet_now) return null;
  return (
    <p role="status" data-testid="chat-quiet-notice" className="rounded-xl bg-warning px-3 py-2.5 text-sm text-warning-foreground">
      {t("chat.quiet", {
        when: settings.next_open_at ? t("chat.quietWhen", { when: formatDateTime(settings.next_open_at, locale) }) : "",
      })}
    </p>
  );
}

/** Plain disclosure on every party screen: moderation can read threads
 *  for safety, so nobody is surprised by it (security S7). */
export async function ModerationNotice() {
  return (
    <p role="note" data-testid="chat-moderation-notice" className="text-sm text-muted-foreground">
      {(await getServerT())("chat.moderationNotice")}
    </p>
  );
}

export async function BlockedNotice({ conversation }: { conversation: ChatConversation }) {
  const t = await getServerT();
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
    <div aria-busy="true" className="flex w-full flex-col gap-3">
      {[0, 1, 2].map((i) => (
        <div key={i} className="h-20 animate-pulse rounded-xl border bg-muted" />
      ))}
    </div>
  );
}

/** One conversation in a list. `title`/`subtitle` differ per side (parent vs staff). */
export async function ConversationRow({
  href,
  title,
  subtitle,
  conversation,
  active = false,
}: {
  href: string;
  title: string;
  subtitle: string;
  conversation: ChatConversation;
  /** The open thread in the desktop two-pane view. */
  active?: boolean;
}) {
  const t = await getServerT();
  const locale = await getServerLocale();
  return (
    <Link
      href={href}
      prefetch={false}
      data-testid="chat-conversation-row"
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex min-h-11 items-center gap-3 rounded-xl border bg-card p-3.5 text-card-foreground shadow-sm transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        active && "border-primary/60 bg-primary/5 shadow-[0_8px_20px_-12px_var(--primary)] ring-1 ring-inset ring-primary/35 hover:bg-primary/10",
      )}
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
          <Pill>{t(isGroup(conversation) ? groupKindKey(conversation) : conversation.counterparty_type === "office" ? "chat.kind.office" : "chat.kind.teacher")}</Pill>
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
          <span className="text-xs text-muted-foreground">{formatDateTime(conversation.last_message_at, locale)}</span>
        ) : null}
      </span>
      <UnreadBadge count={conversation.unread_count} />
    </Link>
  );
}

/** The thread: day groups, own messages on the school-colour side, read receipts,
 *  and a per-message report for the other side's messages. */
export async function MessageList({
  messages,
  viewer,
  reportHidden,
  parent,
  canReport,
  group = false,
}: {
  messages: readonly ChatMessage[];
  /** Which sender kind is "me" (moderation passes null: nobody is me). */
  viewer: SenderKind | null;
  reportHidden: Record<string, string>;
  parent: boolean;
  canReport: boolean;
  group?: boolean;
}) {
  const t = await getServerT();
  const locale = await getServerLocale();
  if (messages.length === 0) return <ChatEmpty title={t("chat.noMessages")} />;
  return (
    <div className="flex flex-col gap-4" data-testid="chat-thread">
      {groupMessagesByDay(messages).map((dayGroup) => (
        <section key={dayGroup.day} className="flex flex-col gap-2">
          <h2 className="text-center text-xs font-semibold text-muted-foreground">{formatLongDate(dayGroup.day, locale)}</h2>
          <ul className="flex flex-col gap-2">
            {dayGroup.items.map((message) => {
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
                      {formatDateTime(message.created_at, locale)}
                      {mine && message.seen_count > 1 ? ` · ${t("chat.seenCount", { count: String(message.seen_count) })}` : mine && message.read_by_other ? ` · ${t("chat.seen")}` : ""}
                    </p>
                  </div>
                  {canReport && !mine ? (
                    <div className="w-full max-w-[85%] sm:max-w-[75%]">
                      <ReportForm hidden={reportHidden} parent={parent} messageId={message.id} group={group} />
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
export async function FilterPills({ items }: { items: { href: string; label: string; active: boolean }[] }) {
  return (
    <nav aria-label={(await getServerT())("chat.unreadOnly")} className="flex flex-wrap gap-2">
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
  return <div className={cn("flex w-full flex-col gap-4 [overflow-wrap:anywhere]", wide && "xl:gap-5")}>{children}</div>;
}

/** The first failed read of a pair, for LoadProblem (keeps the narrowing honest). */
export function firstFailure(...results: SResult<unknown>[]): Exclude<SResult<unknown>, { kind: "ok" }> | null {
  for (const result of results) if (result.kind !== "ok") return result;
  return null;
}

/**
 * Desktop two-pane chat (>=1024px): conversation list on the start side,
 * thread (or the select-a-conversation prompt) beside it. Below lg it is a
 * single column exactly as before — the inbox shows the list, a thread page
 * hides the list (`hideListOnMobile`) so phones keep list -> thread with the
 * bottom tab bar clear. Grid + logical flow mirrors in Urdu RTL. The list
 * pane sticks under the top bar and scrolls on its own; the thread keeps
 * the page scroll so the sticky composer/bottom-nav offsets stay untouched.
 * No caching changes: rows keep prefetch={false}, pages stay no-store.
 */
export async function ChatTwoPane({
  list,
  hideListOnMobile = false,
  children,
}: {
  list: ReactNode;
  hideListOnMobile?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      data-testid="chat-two-pane"
      className="grid items-start gap-4 lg:grid-cols-[minmax(320px,380px)_minmax(0,1fr)] lg:gap-5 xl:grid-cols-[400px_minmax(0,1fr)]"
    >
      <section
        aria-label={(await getServerT())("chat.listLabel")}
        data-testid="chat-list-pane"
        className={cn(
          "min-w-0 flex-col gap-3 lg:sticky lg:top-24 lg:flex lg:max-h-[calc(100dvh-7.5rem)] lg:overflow-y-auto lg:overscroll-contain lg:pe-1 lg:pb-1",
          hideListOnMobile ? "hidden" : "flex",
        )}
      >
        {list}
      </section>
      <section data-testid="chat-thread-pane" className="flex min-w-0 flex-col gap-4">
        {children}
      </section>
    </div>
  );
}

/** Desktop inbox right pane before a conversation is picked (hidden on phones). */
export async function ChatSelectPrompt() {
  const t = await getServerT();
  return (
    <div
      data-testid="chat-select-prompt"
      className="hidden min-h-[420px] flex-col items-center justify-center gap-3 rounded-2xl border border-dashed bg-card/60 px-8 py-12 text-center lg:flex"
    >
      <span
        aria-hidden="true"
        className="flex size-16 items-center justify-center rounded-full bg-primary bg-[image:var(--primary-gradient)] text-primary-foreground shadow-[0_14px_28px_-12px_var(--primary)]"
      >
        <svg viewBox="0 0 24 24" className="size-8 rtl:-scale-x-100" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4 5.5h16v11H9l-5 4z" />
          <path d="M8 9.5h8M8 12.5h5" />
        </svg>
      </span>
      <h2 className="text-lg font-bold tracking-tight">{t("chat.selectTitle")}</h2>
      <p className="max-w-md text-sm leading-relaxed text-muted-foreground">{t("chat.selectHint")}</p>
    </div>
  );
}
