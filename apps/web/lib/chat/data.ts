import "server-only";
import { scall, signal, type SResult } from "@/lib/school/api";
import { unreadTotal, type ChatConversation } from "@/lib/chat/rules";

// Server-side chat reads (API mode). The API checks module, flag, permission and
// eligibility on every call; a refusal becomes a plain screen state, never data.

const init = () => ({ cache: "no-store" as const, signal: signal() });
export const CHAT_PAGE = 50;

// Staff (teacher / office / moderator)
export const staffConversations = (kind: "teacher" | "office" | "group" | undefined, unreadOnly: boolean) =>
  scall((c) =>
    c.GET("/api/v1/chat/conversations", {
      ...init(),
      params: { query: { kind: kind ?? null, unread_only: unreadOnly, limit: CHAT_PAGE } },
    }),
  );
export const staffConversation = (conversation_id: string) =>
  scall((c) => c.GET("/api/v1/chat/conversations/{conversation_id}", { ...init(), params: { path: { conversation_id } } }));
export const staffMessages = (conversation_id: string, beforeSeq: number | undefined) =>
  scall((c) =>
    c.GET("/api/v1/chat/conversations/{conversation_id}/messages", {
      ...init(),
      params: { path: { conversation_id }, query: { before_seq: beforeSeq ?? null, limit: CHAT_PAGE } },
    }),
  );
export const chatSettings = () => scall((c) => c.GET("/api/v1/chat/settings", init()));
export const moderationConversations = () =>
  scall((c) => c.GET("/api/v1/chat/moderation/conversations", { ...init(), params: { query: { limit: CHAT_PAGE } } }));
export const moderationConversation = (conversation_id: string) =>
  scall((c) =>
    c.GET("/api/v1/chat/moderation/conversations/{conversation_id}", { ...init(), params: { path: { conversation_id } } }),
  );
export const moderationMessages = (conversation_id: string, beforeSeq: number | undefined) =>
  scall((c) =>
    c.GET("/api/v1/chat/moderation/conversations/{conversation_id}/messages", {
      ...init(),
      params: { path: { conversation_id }, query: { before_seq: beforeSeq ?? null, limit: CHAT_PAGE } },
    }),
  );
export const chatReports = (status: "open" | "resolved") =>
  scall((c) => c.GET("/api/v1/chat/moderation/reports", { ...init(), params: { query: { status, limit: CHAT_PAGE } } }));

// Parent (per linked child)
export const childContacts = (student_id: string) =>
  scall((c) => c.GET("/api/v1/parent/children/{student_id}/chat/contacts", { ...init(), params: { path: { student_id } } }));
export const childConversations = (student_id: string) =>
  scall((c) =>
    c.GET("/api/v1/parent/children/{student_id}/chat/conversations", { ...init(), params: { path: { student_id } } }),
  );
export const childConversation = (student_id: string, conversation_id: string) =>
  scall((c) =>
    c.GET("/api/v1/parent/children/{student_id}/chat/conversations/{conversation_id}", {
      ...init(),
      params: { path: { student_id, conversation_id } },
    }),
  );
export const childMessages = (student_id: string, conversation_id: string, beforeSeq: number | undefined) =>
  scall((c) =>
    c.GET("/api/v1/parent/children/{student_id}/chat/conversations/{conversation_id}/messages", {
      ...init(),
      params: { path: { student_id, conversation_id }, query: { before_seq: beforeSeq ?? null, limit: CHAT_PAGE } },
    }),
  );

/** Nav badge counts, server-rendered on each page load (no polling). Any refusal or
 *  failure simply means no badge; the screens themselves stay the real check. */
export async function staffUnread(): Promise<number> {
  const result: SResult<ChatConversation[]> = await staffConversations(undefined, true);
  return result.kind === "ok" ? unreadTotal(result.data) : 0;
}

export async function parentUnread(childIds: readonly string[]): Promise<number> {
  const [results, groups] = await Promise.all([
    Promise.all(childIds.slice(0, 6).map((id) => childConversations(id))),
    parentGroups(),
  ]);
  const direct = results.reduce((sum, r) => sum + (r.kind === "ok" ? unreadTotal(r.data) : 0), 0);
  return direct + (groups.kind === "ok" ? unreadTotal(groups.data) : 0);
}

// Groups the office started (individual / class / teachers / custom)
export const chatParticipants = (conversation_id: string) =>
  scall((c) =>
    c.GET("/api/v1/chat/groups/{conversation_id}/participants", {
      ...init(),
      params: { path: { conversation_id } },
    }),
  );
export const parentGroups = () => scall((c) => c.GET("/api/v1/parent/chat/groups", init()));
export const parentGroup = (conversation_id: string) =>
  scall((c) =>
    c.GET("/api/v1/parent/chat/groups/{conversation_id}", {
      ...init(),
      params: { path: { conversation_id } },
    }),
  );
export const parentGroupMessages = (conversation_id: string, beforeSeq: number | undefined) =>
  scall((c) =>
    c.GET("/api/v1/parent/chat/groups/{conversation_id}/messages", {
      ...init(),
      params: { path: { conversation_id }, query: { before_seq: beforeSeq ?? null, limit: CHAT_PAGE } },
    }),
  );
