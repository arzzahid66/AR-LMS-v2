"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { AuthFormState } from "@/lib/auth/form-state";
import { chatErrorKey, cleanMessage, cleanReason, isChatId, safeChatPath, settingsBody } from "@/lib/chat/rules";
import { getT } from "@/lib/i18n";
import { isForwardedAction, isPlatformRequest } from "@/lib/platform/request";
import { errorDetail, scall } from "@/lib/school/api";
import { writeSignal } from "@/lib/school/write";
import { isApiMode } from "@/lib/tenant";

// Chat writes (API mode). The API checks the module, flag, permission, eligibility
// and block state; these actions only shape the form and translate refusals.

async function guard() {
  if (!isApiMode() || (await isPlatformRequest()) || (await isForwardedAction())) redirect("/login");
}

const field = (form: FormData, name: string) => String(form.get(name) ?? "");

/** scall, keeping the status of a refusal (409 blocked, 429 rate limit, …). */
async function write<T>(run: Parameters<typeof scall<T>>[0]) {
  let status = 0;
  const result = await scall<T>(async (client) => {
    const res = await run(client);
    status = res.response.status;
    void errorDetail(res.error);
    return res;
  });
  return { result, status };
}
const lost = (status: number) => status === 0 || status >= 500;

function refresh(form: FormData) {
  for (const path of ["/parent/chat", "/teacher/chat", "/admin/chat", "/admin/my-chat", "/admin/chat/moderation", "/admin/chat/reports"]) {
    revalidatePath(path);
  }
  const back = safeChatPath(field(form, "return_to"));
  if (back) revalidatePath(back.split("?")[0]);
}

function refusal(status: number): AuthFormState {
  const t = getT();
  return { error: t(lost(status) ? "chat.err.lost" : chatErrorKey(status)) };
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
  const t = getT();
  const body = cleanMessage(field(form, "body"));
  if (!body) return { error: t("chat.err.body"), values: { body: field(form, "body") } } satisfies AuthFormState;
  const { result, status } = await run(body);
  refresh(form);
  if (result.kind !== "ok") return { ...refusal(status), values: { body } };
  // Quiet hours: accepted, but the other side is only alerted at the next opening.
  const data: Record<string, string> =
    result.data.quiet && result.data.next_open_at ? { quietNextOpen: result.data.next_open_at } : {};
  return { done: true, data } satisfies AuthFormState;
}

export async function sendParentMessage(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  const student_id = field(form, "student_id");
  const conversation_id = field(form, "conversation_id");
  if (!isChatId(student_id) || !isChatId(conversation_id)) return refusal(404);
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
  if (!isChatId(conversation_id)) return refusal(404);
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
  const t = getT();
  const reason = cleanReason(field(form, "reason"));
  if (!reason) return { error: t("chat.err.reason") } satisfies AuthFormState;
  const messageId = field(form, "message_id");
  const { result, status } = await run(reason, isChatId(messageId) ? messageId : null);
  refresh(form);
  return result.kind === "ok" ? ({ done: true } satisfies AuthFormState) : refusal(status);
}

export async function reportParentChat(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  const student_id = field(form, "student_id");
  const conversation_id = field(form, "conversation_id");
  if (!isChatId(student_id) || !isChatId(conversation_id)) return refusal(404);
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
  if (!isChatId(conversation_id)) return refusal(404);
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
  if (!isChatId(conversation_id)) return refusal(404);
  const reason = cleanReason(field(form, "reason"));
  if (!reason) return { error: getT()("chat.err.reason") };
  const { result, status } = await write((c) =>
    c.POST("/api/v1/chat/conversations/{conversation_id}/block", {
      params: { path: { conversation_id } },
      body: { reason },
      signal: writeSignal(),
    }),
  );
  refresh(form);
  return result.kind === "ok" ? { done: true } : refusal(status);
}

export async function unblockChat(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const conversation_id = field(form, "conversation_id");
  if (!isChatId(conversation_id)) return refusal(404);
  const { result, status } = await write((c) =>
    c.POST("/api/v1/chat/conversations/{conversation_id}/unblock", {
      params: { path: { conversation_id } },
      signal: writeSignal(),
    }),
  );
  refresh(form);
  return result.kind === "ok" ? { done: true } : refusal(status);
}

export async function resolveReport(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const report_id = field(form, "report_id");
  if (!isChatId(report_id)) return refusal(404);
  const note = field(form, "note").trim();
  const { result, status } = await write((c) =>
    c.POST("/api/v1/chat/moderation/reports/{report_id}/resolve", {
      params: { path: { report_id } },
      body: { note: note ? note.slice(0, 1000) : null },
      signal: writeSignal(),
    }),
  );
  refresh(form);
  if (result.kind !== "ok") return refusal(status);
  // Redirect with a notice: returning done re-renders the open list without
  // the resolved card, unmounting the form before its note can be read (QA).
  redirect("/admin/chat/reports?resolved=1");
}

export async function saveChatSettings(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const body = settingsBody(form.getAll("office_days").map(String), field(form, "office_start"), field(form, "office_end"), form.get("quiet_enabled") === "on");
  if (!body) return { error: getT()("chat.settings.err") };
  const { result, status } = await write((c) => c.PUT("/api/v1/chat/settings", { body, signal: writeSignal() }));
  refresh(form);
  revalidatePath("/admin/chat/settings");
  return result.kind === "ok" ? { done: true } : refusal(status);
}
