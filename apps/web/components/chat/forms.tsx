"use client";

import { useLocale, useT } from "@/components/locale-provider";
import { useActionState, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { initialAuthState, type AuthFormState } from "@/lib/auth/form-state";
import {
  blockChat,
  markParentGroupRead,
  markParentRead,
  markStaffRead,
  reportParentChat,
  reportParentGroupChat,
  reportStaffChat,
  resolveReport,
  saveChatSettings,
  sendParentGroupMessage,
  sendParentMessage,
  sendStaffMessage,
  startParentChat,
  unblockChat,
} from "@/lib/chat/actions";
import { orLost } from "@/lib/chat/offline";
import { DAY_KEYS, MESSAGE_MAX, shortTime, type ChatSettings } from "@/lib/chat/rules";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";

// Chat forms (client): every write is a server action; the API is the real check.

type Hidden = Record<string, string>;
const hiddenInputs = (hidden: Hidden) =>
  Object.entries(hidden).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />);

function StateNote({ state, doneText }: { state: AuthFormState; doneText?: string }) {
  const t = useT();
  const locale = useLocale() ?? "en";
  if (state.error)
    return (
      <p role="alert" className="rounded-md bg-danger px-3 py-2 text-sm text-danger-foreground">
        {state.error}
      </p>
    );
  if (state.done && state.data?.quietNextOpen)
    return (
      <p role="status" className="rounded-md bg-warning px-3 py-2 text-sm text-warning-foreground">
        {t("chat.quietSent", { when: t("chat.quietWhen", { when: formatDateTime(state.data.quietNextOpen, locale) }) })}
      </p>
    );
  if (state.done && doneText)
    return (
      <p role="status" className="rounded-md bg-success px-3 py-2 text-sm text-success-foreground">
        {doneText}
      </p>
    );
  return null;
}

/** Mark the thread read once it is actually on screen (never on link prefetch). */
export function MarkRead({
  studentId,
  conversationId,
  group = false,
}: {
  studentId?: string;
  conversationId: string;
  group?: boolean;
}) {
  const done = useRef(false);
  useEffect(() => {
    if (done.current) return;
    done.current = true;
    void (group
      ? markParentGroupRead(conversationId)
      : studentId
        ? markParentRead(studentId, conversationId)
        : markStaffRead(conversationId)
    ).catch(() => {});
  }, [studentId, conversationId, group]);
  return null;
}

/** Realtime by polling (Vercel-friendly): refresh this screen every 4s
 *  while it is visible, so new messages, unread and seen appear live on
 *  both sides without a socket. In a thread it also marks read, so the
 *  other side sees "Seen" while you are looking at it. */
export function LiveRefresh({
  studentId,
  conversationId,
  group = false,
}: {
  studentId?: string;
  conversationId?: string;
  group?: boolean;
}) {
  const router = useRouter();
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState !== "visible") return;
      router.refresh();
      if (conversationId) {
        void (group
          ? markParentGroupRead(conversationId)
          : studentId
            ? markParentRead(studentId, conversationId)
            : markStaffRead(conversationId)
        ).catch(() => {});
      }
    };
    const id = setInterval(tick, 4000);
    return () => clearInterval(id);
  }, [router, studentId, conversationId, group]);
  return null;
}

/** Parent contact with no thread yet: get-or-create on tap, then the action redirects. */
export function StartChatButton({ studentId, staffId, office, label }: { studentId: string; staffId: string | null; office: boolean; label: string }) {
  const t = useT();
  const [state, formAction, pending] = useActionState(
    orLost(t, async (_prev, form) => {
      await startParentChat(form); // redirects into the thread on success
      return {};
    }),
    initialAuthState,
  );
  return (
    <form action={formAction} className="flex max-w-44 shrink-0 flex-col items-end gap-1">
      {hiddenInputs({ student_id: studentId, staff_id: staffId ?? "", counterparty_type: office ? "office" : "teacher" })}
      <Button type="submit" variant="outline" disabled={pending} className="min-h-11 shrink-0" aria-label={label}>
        {t("chat.start")}
      </Button>
      <StateNote state={state} />
    </form>
  );
}

export function SendForm({ hidden, parent, group = false }: { hidden: Hidden; parent: boolean; group?: boolean }) {
  const t = useT();
  const [body, setBody] = useState("");
  const [state, formAction, pending] = useActionState(
    orLost(t, async (prev: AuthFormState, form: FormData) => {
      const result = await (group ? sendParentGroupMessage : parent ? sendParentMessage : sendStaffMessage)(prev, form);
      if (result.done) setBody("");
      return result;
    }),
    initialAuthState,
  );
  const count = Array.from(body).length;
  return (
    <form
      action={formAction}
      // Sticky composer: stays in thumb reach in a long thread, above the parent
      // bottom bar (--fss-bottom-nav, set by the shell) and the home indicator.
      className="sticky bottom-[calc(var(--fss-bottom-nav,0px)+env(safe-area-inset-bottom))] z-30 flex flex-col gap-2 rounded-2xl border bg-background/95 p-3 shadow-[0_-4px_24px_rgba(0,0,0,0.08)] backdrop-blur md:bottom-4 print:static"
      data-testid="chat-send-form"
    >
      {hiddenInputs(hidden)}
      <StateNote state={state} />
      <label className="sr-only" htmlFor="chat-body">
        {t("chat.placeholder")}
      </label>
      <textarea
        id="chat-body"
        name="body"
        rows={2}
        maxLength={MESSAGE_MAX}
        required
        value={body}
        onChange={(e) => setBody(e.target.value)}
        placeholder={t("chat.placeholder")}
        className="min-h-11 w-full rounded-xl border bg-background px-3 py-2.5 text-base outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">{t("chat.chars", { count: String(count), max: String(MESSAGE_MAX) })}</span>
        <Button type="submit" disabled={pending || count === 0} className="min-h-11 min-w-24">
          {pending ? t("chat.sending") : t("chat.send")}
        </Button>
      </div>
    </form>
  );
}

/** Report the thread (or one message): collapsed until tapped, 44px targets. */
export function ReportForm({ hidden, parent, messageId, group = false }: { hidden: Hidden; parent: boolean; messageId?: string; group?: boolean }) {
  const t = useT();
  const [state, formAction, pending] = useActionState(orLost(t, group ? reportParentGroupChat : parent ? reportParentChat : reportStaffChat), initialAuthState);
  if (state.done) return <StateNote state={state} doneText={t("chat.reportDone")} />;
  return (
    <details className="rounded-xl border bg-card px-3 py-1" data-testid="chat-report">
      <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium">
        {messageId ? t("chat.reportMessage") : t("chat.reportTitle")}
      </summary>
      <form action={formAction} className="flex flex-col gap-2 pb-3">
        {hiddenInputs({ ...hidden, message_id: messageId ?? "" })}
        <StateNote state={state} />
        <p className="text-sm text-muted-foreground">{t("chat.reportHint")}</p>
        <label className="text-sm font-medium" htmlFor={`report-reason-${messageId ?? "thread"}`}>
          {t("chat.reportReason")}
        </label>
        <textarea
          id={`report-reason-${messageId ?? "thread"}`}
          name="reason"
          rows={2}
          maxLength={1000}
          required
          className="min-h-11 w-full rounded-xl border bg-background px-3 py-2.5 text-base outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
        <Button type="submit" variant="outline" disabled={pending} className="min-h-11 self-start">
          {t("chat.reportSend")}
        </Button>
      </form>
    </details>
  );
}

export function BlockForm({ hidden, blocked }: { hidden: Hidden; blocked: boolean }) {
  const t = useT();
  // Remember which action was taken: after the refresh `blocked` flips, and a
  // note keyed on the prop would say "unblocked" right after blocking (QA).
  const [acted, setActed] = useState<"block" | "unblock" | null>(null);
  const [state, formAction, pending] = useActionState(
    orLost(t, async (prev: AuthFormState, form: FormData) => {
      setActed(blocked ? "unblock" : "block");
      return (blocked ? unblockChat : blockChat)(prev, form);
    }),
    initialAuthState,
  );
  return (
    <form action={formAction} className="flex flex-col gap-2" data-testid="chat-block-form">
      {hiddenInputs(hidden)}
      <StateNote state={state} doneText={t(acted === "unblock" ? "chat.unblockDone" : "chat.blockDone")} />
      {!blocked ? (
        <>
          <p className="text-sm text-muted-foreground">{t("chat.blockHint")}</p>
          <label className="text-sm font-medium" htmlFor="block-reason">
            {t("chat.blockReason")}
          </label>
          <textarea
            id="block-reason"
            name="reason"
            rows={2}
            maxLength={1000}
            required
            className="min-h-11 w-full rounded-xl border bg-background px-3 py-2.5 text-base outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </>
      ) : null}
      <Button type="submit" variant="outline" disabled={pending} className="min-h-11 self-start">
        {t(blocked ? "chat.unblock" : "chat.block")}
      </Button>
    </form>
  );
}

export function ResolveForm({ reportId }: { reportId: string }) {
  const t = useT();
  const [state, formAction, pending] = useActionState(orLost(t, resolveReport), initialAuthState);
  if (state.done) return <StateNote state={state} doneText={t("chat.reports.resolvedDone")} />;
  return (
    <form action={formAction} className="flex flex-col gap-2" data-testid="chat-resolve-form">
      {hiddenInputs({ report_id: reportId, return_to: "/admin/chat/reports" })}
      <StateNote state={state} />
      <label className="text-sm font-medium" htmlFor={`resolve-note-${reportId}`}>
        {t("chat.reports.note")}
      </label>
      <textarea
        id={`resolve-note-${reportId}`}
        name="note"
        rows={2}
        maxLength={1000}
        className="min-h-11 w-full rounded-xl border bg-background px-3 py-2.5 text-base outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
      <Button type="submit" disabled={pending} className="min-h-11 self-start">
        {t("chat.reports.resolve")}
      </Button>
    </form>
  );
}

export function SettingsForm({ settings }: { settings: ChatSettings }) {
  const t = useT();
  const [state, formAction, pending] = useActionState(orLost(t, saveChatSettings), initialAuthState);
  const input = "min-h-11 rounded-xl border bg-background px-3 py-2 text-base outline-none focus-visible:ring-2 focus-visible:ring-ring";
  return (
    <form action={formAction} className="flex flex-col gap-4" data-testid="chat-settings-form">
      <StateNote state={state} doneText={t("chat.settings.saved")} />
      <fieldset className="flex flex-col gap-2">
        <legend className="text-sm font-semibold">{t("chat.settings.days")}</legend>
        <div className="flex flex-wrap gap-2">
          {DAY_KEYS.map((key, i) => (
            <label
              key={key}
              className={cn(
                "flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border px-3 text-sm font-medium has-[:checked]:border-primary has-[:checked]:bg-primary has-[:checked]:text-primary-foreground",
              )}
            >
              <input type="checkbox" name="office_days" value={i + 1} defaultChecked={settings.office_days.includes(i + 1)} className="size-4 accent-current" />
              {t(key)}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="flex flex-wrap gap-4">
        <label className="flex flex-col gap-1 text-sm font-medium">
          {t("chat.settings.start")}
          <input type="time" name="office_start" required defaultValue={shortTime(settings.office_start)} className={input} />
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">
          {t("chat.settings.end")}
          <input type="time" name="office_end" required defaultValue={shortTime(settings.office_end)} className={input} />
        </label>
      </div>
      <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-xl border px-3 py-2.5">
        <input type="checkbox" name="quiet_enabled" defaultChecked={settings.quiet_enabled} className="mt-0.5 size-5 shrink-0" />
        <span className="flex flex-col">
          <span className="text-sm font-medium">{t("chat.settings.quiet")}</span>
          <span className="text-xs text-muted-foreground">{t("chat.settings.quietHint")}</span>
        </span>
      </label>
      <p className="text-xs text-muted-foreground">{t("chat.settings.timezone", { timezone: settings.timezone })}</p>
      <Button type="submit" disabled={pending} className="min-h-11 self-start min-w-40">
        {t("chat.settings.save")}
      </Button>
    </form>
  );
}
