"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { AuthFormState } from "@/lib/auth/form-state";
import { chatErrorKey, cleanMessage, cleanReason, isChatId, safeChatPath, settingsBody } from "@/lib/chat/rules";
import { isForwardedAction, isPlatformRequest } from "@/lib/platform/request";
import { errorDetail, scall } from "@/lib/school/api";
import { writeSignal } from "@/lib/school/write";
import { isApiMode } from "@/lib/tenant";
import { getServerT } from "@/lib/i18n-server";

// Chat writes (API mode). The API checks the module, flag, permission, eligibility
// and block state; these actions only shape the form and translate refusals.

async function guard() {
  if (!isApiMode() || (await isPlatformRequest()) || (await isForwardedAction())) redirect("/login");
}

const field = (form: FormData, name: string) => String(form.get(name) ?? "");

/** scall, keeping the status + detail of a refusal (409 blocked, 429 rate limit, …). */
async function write<T>(run: Parameters<typeof scall<T>>[0]) {
  let status = 0;
  let detail = "";
  const result = await scall<T>(async (client) => {
    const res = await run(client);
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  return { result, status, detail };
}
const lost = (status: number) => status === 0 || status >= 500;

function refresh(form: FormData) {
  for (const path of ["/parent/chat", "/teacher/chat", "/admin/chat", "/admin/my-chat", "/admin/chat/moderation", "/admin/chat/reports"]) {
    revalidatePath(path);
  }
  const back = safeChatPath(field(form, "return_to"));
  if (back) revalidatePath(back.split("?")[0]);
}

async function refusal(status: number, detail = ""): Promise<AuthFormState> {
  const t = await getServerT();
  return { error: t(lost(status) ? "chat.err.lost" : chatErrorKey(status, detail)) };
}

/** Parent taps a contact with no thread yet: get-or-create, then open the thread. */
export async function startParentChat(form: FormData): Promise<void> {
  await guard();
  const student_id = field(form, "student_id");
  const staff_id = field(form, "staff_id");
  const counterparty_type = field(form, "counterparty_type") === "office" ? "office" : "teacher";
  if (!isChatId(student_id) || (counterparty_type === "teacher" && !isChatId(staff_id))) redirect("/parent/chat");
  const { result } = await write((c) =>
    c.POST("/api/v1/parent/children/{student_id}/chat/conversations", {
      params: { path: { student_id } },
      body: { counterparty_type, staff_id: counterparty_type === "teacher" ? staff_id : null },
      signal: writeSignal(),
    }),
  );
  refresh(form);
  if (result.kind === "ok") redirect(`/parent/chat/${result.data.id}?child=${student_id}`);
  redirect(`/parent/chat?child=${student_id}&error=1`);
}

async function send(form: FormData, run: (body: string) => ReturnType<typeof write<{ quiet: boolean; next_open_at: string | null }>>) {
  await guard();
  const t = await getServerT();
  const body = cleanMessage(field(form, "body"));
  if (!body) return { error: t("chat.err.body"), values: { body: field(form, "body") } } satisfies AuthFormState;
  const { result, status, detail } = await run(body);
  refresh(form);
  if (result.kind !== "ok") return { ...(await refusal(status, detail)), values: { body } };
  // Quiet hours: accepted, but the other side is only alerted at the next opening.
  const data: Record<string, string> =
    result.data.quiet && result.data.next_open_at ? { quietNextOpen: result.data.next_open_at } : {};
  return { done: true, data } satisfies AuthFormState;
}

export async function sendParentMessage(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  const student_id = field(form, "student_id");
  const conversation_id = field(form, "conversation_id");
  if (!isChatId(student_id) || !isChatId(conversation_id)) return await refusal(404);
  return send(form, (body) =>
    write((c) =>
      c.POST("/api/v1/parent/children/{student_id}/chat/conversations/{conversation_id}/messages", {
        params: { path: { student_id, conversation_id } },
        body: { body },
        signal: writeSignal(),
      }),
    ),
  );
}

export async function sendStaffMessage(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  const conversation_id = field(form, "conversation_id");
  if (!isChatId(conversation_id)) return await refusal(404);
  return send(form, (body) =>
    write((c) =>
      c.POST("/api/v1/chat/conversations/{conversation_id}/messages", {
        params: { path: { conversation_id } },
        body: { body },
        signal: writeSignal(),
      }),
    ),
  );
}

/** Read-on-open, called by the thread screen once it is actually shown (not on prefetch). */
export async function markParentRead(student_id: string, conversation_id: string): Promise<void> {
  await guard();
  if (!isChatId(student_id) || !isChatId(conversation_id)) return;
  await write((c) =>
    c.POST("/api/v1/parent/children/{student_id}/chat/conversations/{conversation_id}/read", {
      params: { path: { student_id, conversation_id } },
      body: {},
      signal: writeSignal(),
    }),
  );
  revalidatePath("/parent/chat");
}

export async function markStaffRead(conversation_id: string): Promise<void> {
  await guard();
  if (!isChatId(conversation_id)) return;
  await write((c) =>
    c.POST("/api/v1/chat/conversations/{conversation_id}/read", {
      params: { path: { conversation_id } },
      body: {},
      signal: writeSignal(),
    }),
  );
  revalidatePath("/teacher/chat");
  revalidatePath("/admin/chat");
  revalidatePath("/admin/my-chat");
}

async function report(form: FormData, run: (reason: string, messageId: string | null) => ReturnType<typeof write<unknown>>) {
  await guard();
  const t = await getServerT();
  const reason = cleanReason(field(form, "reason"));
  if (!reason) return { error: t("chat.err.reason") } satisfies AuthFormState;
  const messageId = field(form, "message_id");
  const { result, status, detail } = await run(reason, isChatId(messageId) ? messageId : null);
  refresh(form);
  return result.kind === "ok" ? ({ done: true } satisfies AuthFormState) : await refusal(status, detail);
}

export async function reportParentChat(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  const student_id = field(form, "student_id");
  const conversation_id = field(form, "conversation_id");
  if (!isChatId(student_id) || !isChatId(conversation_id)) return await refusal(404);
  return report(form, (reason, message_id) =>
    write((c) =>
      c.POST("/api/v1/parent/children/{student_id}/chat/conversations/{conversation_id}/report", {
        params: { path: { student_id, conversation_id } },
        body: { reason, message_id },
        signal: writeSignal(),
      }),
    ),
  );
}

export async function reportStaffChat(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  const conversation_id = field(form, "conversation_id");
  if (!isChatId(conversation_id)) return await refusal(404);
  return report(form, (reason, message_id) =>
    write((c) =>
      c.POST("/api/v1/chat/conversations/{conversation_id}/report", {
        params: { path: { conversation_id } },
        body: { reason, message_id },
        signal: writeSignal(),
      }),
    ),
  );
}

export async function blockChat(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const conversation_id = field(form, "conversation_id");
  if (!isChatId(conversation_id)) return await refusal(404);
  const reason = cleanReason(field(form, "reason"));
  if (!reason) return { error: (await getServerT())("chat.err.reason") };
  const { result, status, detail } = await write((c) =>
    c.POST("/api/v1/chat/conversations/{conversation_id}/block", {
      params: { path: { conversation_id } },
      body: { reason },
      signal: writeSignal(),
    }),
  );
  refresh(form);
  return result.kind === "ok" ? { done: true } : await refusal(status, detail);
}

export async function unblockChat(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const conversation_id = field(form, "conversation_id");
  if (!isChatId(conversation_id)) return await refusal(404);
  const { result, status, detail } = await write((c) =>
    c.POST("/api/v1/chat/conversations/{conversation_id}/unblock", {
      params: { path: { conversation_id } },
      signal: writeSignal(),
    }),
  );
  refresh(form);
  return result.kind === "ok" ? { done: true } : await refusal(status, detail);
}

export async function resolveReport(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const report_id = field(form, "report_id");
  if (!isChatId(report_id)) return await refusal(404);
  const note = field(form, "note").trim();
  const { result, status, detail } = await write((c) =>
    c.POST("/api/v1/chat/moderation/reports/{report_id}/resolve", {
      params: { path: { report_id } },
      body: { note: note ? note.slice(0, 1000) : null },
      signal: writeSignal(),
    }),
  );
  refresh(form);
  if (result.kind !== "ok") return await refusal(status, detail);
  // Redirect with a notice: returning done re-renders the open list without
  // the resolved card, unmounting the form before its note can be read (QA).
  redirect("/admin/chat/reports?resolved=1");
}

export async function saveChatSettings(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const body = settingsBody(form.getAll("office_days").map(String), field(form, "office_start"), field(form, "office_end"), form.get("quiet_enabled") === "on");
  if (!body) return { error: (await getServerT())("chat.settings.err") };
  const { result, status, detail } = await write((c) => c.PUT("/api/v1/chat/settings", { body, signal: writeSignal() }));
  refresh(form);
  revalidatePath("/admin/chat/settings");
  return result.kind === "ok" ? { done: true } : await refusal(status, detail);
}

/** Office search for the New-conversation flow (parents/teachers/classes).
 *  Returns [] on any refusal — the API is the real permission check. */
export async function searchChatPeople(
  q: string,
  type: "parents" | "teachers" | "classes",
): Promise<{ kind: string; user_id: string | null; name: string; subtitle: string; class_id: string | null; section_id: string | null; parent_count: number }[]> {
  await guard();
  const { result } = await write((c) =>
    c.GET("/api/v1/chat/search", { params: { query: { q: q.slice(0, 100), type } }, signal: writeSignal() }),
  );
  if (result.kind !== "ok") return [];
  return result.data.map((item) => ({
    kind: item.kind,
    user_id: item.user_id ?? null,
    name: item.name,
    subtitle: item.subtitle,
    class_id: item.class_id ?? null,
    section_id: item.section_id ?? null,
    parent_count: item.parent_count,
  }));
}

/** Office starts a conversation (individual / class / teachers / custom),
 *  then opens its thread. People/class arrive as JSON in hidden fields. */
export async function createChatGroup(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const t = await getServerT();
  const kind = field(form, "kind");
  if (!["individual", "class_parents", "teachers", "custom"].includes(kind)) {
    return { error: t("chat.new.err") };
  }
  let participants: { user_id: string; kind: "parent" | "teacher" | "office" }[] = [];
  try {
    const parsed: unknown = JSON.parse(field(form, "participants") || "[]");
    if (Array.isArray(parsed)) {
      participants = parsed.filter(
        (p): p is { user_id: string; kind: "parent" | "teacher" | "office" } =>
          typeof p === "object" && p !== null &&
          isChatId(String((p as { user_id?: unknown }).user_id ?? "")) &&
          ["parent", "teacher", "office"].includes(String((p as { kind?: unknown }).kind ?? "")),
      );
    }
  } catch {
    return { error: t("chat.new.err") };
  }
  const class_id = field(form, "class_id");
  const section_id = field(form, "section_id");
  const first = cleanMessage(field(form, "first_message"));
  const title = field(form, "title").trim().slice(0, 120);
  const { result, status, detail } = await write((c) =>
    c.POST("/api/v1/chat/groups", {
      body: {
        kind: kind as "individual" | "class_parents" | "teachers" | "custom",
        title: title || null,
        participants,
        class_id: isChatId(class_id) ? class_id : null,
        section_id: isChatId(section_id) ? section_id : null,
        first_message: first,
      },
      signal: writeSignal(),
    }),
  );
  refresh(form);
  if (result.kind !== "ok") {
    const key = chatErrorKey(status, detail);
    return { error: t(lost(status) ? "chat.err.lost" : key === "chat.err.generic" ? "chat.new.err" : key) };
  }
  redirect(`/admin/chat/${result.data.id}`);
}

export async function addChatParticipants(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const conversation_id = field(form, "conversation_id");
  const user_id = field(form, "user_id");
  const kind = field(form, "kind");
  if (!isChatId(conversation_id) || !isChatId(user_id) || !["parent", "teacher", "office"].includes(kind)) {
    return await refusal(404);
  }
  const { result, status, detail } = await write((c) =>
    c.POST("/api/v1/chat/groups/{conversation_id}/participants", {
      params: { path: { conversation_id } },
      body: { participants: [{ user_id, kind: kind as "parent" | "teacher" | "office" }] },
      signal: writeSignal(),
    }),
  );
  refresh(form);
  return result.kind === "ok" ? { done: true } : await refusal(status, detail);
}

export async function removeChatParticipant(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const conversation_id = field(form, "conversation_id");
  const user_id = field(form, "user_id");
  if (!isChatId(conversation_id) || !isChatId(user_id)) return await refusal(404);
  const { result, status, detail } = await write((c) =>
    c.DELETE("/api/v1/chat/groups/{conversation_id}/participants/{user_id}", {
      params: { path: { conversation_id, user_id } },
      signal: writeSignal(),
    }),
  );
  refresh(form);
  return result.kind === "ok" ? { done: true } : await refusal(status, detail);
}

export async function sendParentGroupMessage(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  const conversation_id = field(form, "conversation_id");
  if (!isChatId(conversation_id)) return await refusal(404);
  return send(form, (body) =>
    write((c) =>
      c.POST("/api/v1/parent/chat/groups/{conversation_id}/messages", {
        params: { path: { conversation_id } },
        body: { body },
        signal: writeSignal(),
      }),
    ),
  );
}

export async function markParentGroupRead(conversation_id: string): Promise<void> {
  await guard();
  if (!isChatId(conversation_id)) return;
  await write((c) =>
    c.POST("/api/v1/parent/chat/groups/{conversation_id}/read", {
      params: { path: { conversation_id } },
      body: {},
      signal: writeSignal(),
    }),
  );
  revalidatePath("/parent/chat");
}

export async function reportParentGroupChat(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  const conversation_id = field(form, "conversation_id");
  if (!isChatId(conversation_id)) return await refusal(404);
  return report(form, (reason, message_id) =>
    write((c) =>
      c.POST("/api/v1/parent/chat/groups/{conversation_id}/report", {
        params: { path: { conversation_id } },
        body: { reason, message_id },
        signal: writeSignal(),
      }),
    ),
  );
}
