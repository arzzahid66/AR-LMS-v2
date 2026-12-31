// Teacher–parent chat: the pure rules (no Next.js imports) — who sees which inbox,
// message/reason validation, unread totals, day grouping and the office-hours form.
// The API checks everything again; these only shape the screens.
import type { components } from "@fss/api-client";
import { charCount, karachiDay } from "@/lib/announcements/rules";
import type { MessageKey } from "@/messages/en";

type S = components["schemas"];
export type ChatContact = S["ChatContactOut"];
export type ChatContacts = S["ChatContactsOut"];
export type ChatConversation = S["ChatConversationOut"];
export type ChatMessage = S["ChatMessageOut"];
export type ChatReport = S["ChatReportOut"];
export type ChatSettings = S["ChatSettingsOut"];
export type ChatParticipant = S["ParticipantOut"];
export type ChatSearchItem = S["SearchItemOut"];
export type GroupKind = NonNullable<ChatConversation["group_kind"]>;
export type SenderKind = ChatMessage["sender_kind"];

export const MESSAGE_MAX = 2000; // matches the API (text-only v1)
export const REASON_MAX = 1000;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isChatId = (value: string | undefined): value is string => Boolean(value && UUID_RE.test(value));

/** Where "Messages" leads in the admin area: office inbox, else moderation, else own
 *  teacher inbox. Null = no menu entry (e.g. accountant). */
export function chatHref(permissions: readonly string[]): string | null {
  if (permissions.includes("chat.manage")) return "/admin/chat";
  if (permissions.includes("chat.moderate")) return "/admin/chat/moderation";
  if (permissions.includes("chat.view")) return "/admin/my-chat";
  return null;
}

export const canModerate = (permissions: readonly string[]) => permissions.includes("chat.moderate");
export const canManageChat = (permissions: readonly string[]) => permissions.includes("chat.manage");

/** A message the API will accept: 1–2000 characters, no NUL. Returns the trimmed body. */
export function cleanMessage(raw: string): string | null {
  const body = raw.trim();
  return charCount(body) >= 1 && charCount(body) <= MESSAGE_MAX && !body.includes("\0") ? body : null;
}

/** A report/block reason the API will accept. Returns the trimmed reason. */
export function cleanReason(raw: string): string | null {
  const reason = raw.trim();
  return charCount(reason) >= 1 && charCount(reason) <= REASON_MAX && !reason.includes("\0") ? reason : null;
}

/** Total unread across conversations (nav badge). */
export const unreadTotal = (items: readonly { unread_count: number }[]): number =>
  items.reduce((sum, item) => sum + Math.max(0, item.unread_count), 0);

/** Badge text: nothing at zero, capped so the pill never stretches the menu. */
export const badgeText = (count: number): string | null => (count <= 0 ? null : count > 99 ? "99+" : String(count));

/** Class teacher first, then subject teachers, office last; name order inside a group. */
export function sortContacts(contacts: readonly ChatContact[]): ChatContact[] {
  const rank = (c: ChatContact) => (c.counterparty_type === "office" ? 2 : c.is_class_teacher ? 0 : 1);
  return [...contacts].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

/** Oldest-first messages grouped under their school-time day, order kept. */
export function groupMessagesByDay(messages: readonly ChatMessage[]): { day: string; items: ChatMessage[] }[] {
  const groups: { day: string; items: ChatMessage[] }[] = [];
  for (const message of messages) {
    const day = karachiDay(message.created_at);
    const last = groups[groups.length - 1];
    if (last && last.day === day) last.items.push(message);
    else groups.push({ day, items: [message] });
  }
  return groups;
}

/** The seq a "load older" link asks for, or null when the thread start is on screen. */
export function olderBeforeSeq(messages: readonly ChatMessage[], pageSize: number): number | null {
  if (messages.length < pageSize || messages.length === 0) return null;
  const first = Math.min(...messages.map((m) => m.seq));
  return first > 1 ? first : null;
}

/** "08:00:00" (API time) -> "08:00" for display and <input type="time">. */
export const shortTime = (time: string): string => time.slice(0, 5);

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export type SettingsForm = { office_days: number[]; office_start: string; office_end: string; quiet_enabled: boolean };

/** The office-hours form -> API body, or null when invalid (no day, bad time, end ≤ start). */
export function settingsBody(days: readonly string[], start: string, end: string, quiet: boolean): SettingsForm | null {
  const office_days = [...new Set(days.map(Number))].filter((d) => Number.isInteger(d) && d >= 1 && d <= 7).sort((a, b) => a - b);
  if (office_days.length === 0 || !TIME_RE.test(start) || !TIME_RE.test(end) || end <= start) return null;
  return { office_days, office_start: start, office_end: end, quiet_enabled: quiet };
}

/** ISO weekday (1 = Monday … 7 = Sunday) -> message key for the settings checkboxes. */
export const DAY_KEYS: readonly MessageKey[] = [
  "chat.day.mon",
  "chat.day.tue",
  "chat.day.wed",
  "chat.day.thu",
  "chat.day.fri",
  "chat.day.sat",
  "chat.day.sun",
];

/** A refusal from the API -> the message to show. 409 = blocked, 429 = too fast. */
export function chatErrorKey(status: number, detail = ""): MessageKey {
  if (detail.includes("needs one participant")) return "chat.err.lastParticipant";
  if (detail.includes("add at least one person")) return "chat.err.needPerson";
  if (status === 409) return "chat.err.blocked";
  if (status === 429) return "chat.err.rate";
  if (status === 404) return "chat.err.gone";
  if (status === 403) return "chat.err.noAccess";
  return "chat.err.generic";
}

/** Only same-area chat paths may be revalidated/returned to (never an open redirect). */
export function safeChatPath(path: string): string | null {
  return /^\/(parent|teacher|admin)\/(chat|my-chat)(\/[0-9a-f-]{36})?(\?child=[0-9a-f-]{36})?$/i.test(path) ? path : null;
}

/** A group/individual conversation the office started (not child-anchored). */
export const isGroup = (c: ChatConversation): boolean => c.conversation_kind === "group";

/** Row/thread title per side: group title, else the other party's name. */
export function conversationTitle(c: ChatConversation, side: "staff" | "parent"): string {
  if (isGroup(c)) return c.title ?? c.counterparty_name;
  return side === "staff" ? c.parent_name : c.counterparty_name;
}

/** Subtitle under a group title: kind + members (+ class when anchored). */
export function groupSubtitle(c: ChatConversation): string {
  const where = c.class_name ? `${c.class_name}${c.section_name ? ` ${c.section_name}` : ""} · ` : "";
  return `${where}${c.participant_count}`;
}

/** Message-key for a group's kind pill. */
export function groupKindKey(c: ChatConversation): MessageKey {
  switch (c.group_kind) {
    case "class_parents":
      return "chat.group.classParents";
    case "teachers":
      return "chat.group.teachers";
    case "individual":
      return "chat.group.individual";
    default:
      return "chat.group.custom";
  }
}

/** Selected people for a new conversation, deduped by login. */
export type PickedPerson = { user_id: string; kind: "parent" | "teacher" | "office"; name: string; subtitle: string };
export function togglePicked(picked: readonly PickedPerson[], person: PickedPerson): PickedPerson[] {
  return picked.some((p) => p.user_id === person.user_id)
    ? picked.filter((p) => p.user_id !== person.user_id)
    : [...picked, person];
}

/** What the office is creating, from the New-conversation picks. One person
 *  (no class) is an individual thread; several is a custom group; a class
 *  pick broadcasts to its parents or its teachers. */
export function createKind(input: {
  classPicked: boolean;
  audience: "parents" | "teachers";
  people: number;
}): "individual" | "custom" | "class_parents" | "teachers" {
  if (input.classPicked) return input.audience === "parents" ? "class_parents" : "teachers";
  return input.people <= 1 ? "individual" : "custom";
}
