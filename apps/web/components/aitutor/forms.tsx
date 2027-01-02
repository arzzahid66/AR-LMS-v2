"use client";

import { useT } from "@/components/locale-provider";
import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { FormField, fieldAria } from "@/components/ui/form-field";
import { initialAuthState, type AuthFormState } from "@/lib/auth/form-state";
import { keepOnFailure } from "@/lib/fee-desk/offline";
import { askTutor, saveTutorSettings } from "@/lib/aitutor/actions";
import { CITATION_KIND_KEYS, parseCitations, type TutorStatus } from "@/lib/aitutor/rules";
import { cn } from "@/lib/utils";

// AI tutor forms (client): every write is a server action; the API is
// the real check. Nothing is stored on the phone: a dropped connection
// keeps the typed question on this screen and says so plainly
// (keepOnFailure), and an answer only ever shows after the server
// replies. Tap targets are at least 44px for phones at 360px.

function StateNote({ state }: { state: AuthFormState }) {
  if (!state.error) return null;
  return (
    <p role="alert" className="rounded-md bg-danger px-3 py-2 text-sm text-danger-foreground">
      {state.error}
    </p>
  );
}

/** Parent ask box: subject (optional), language, question, cited answer. */
export function AskTutorForm({ studentId, status }: { studentId: string; status: TutorStatus }) {
  const t = useT();
  const [state, formAction, pending] = useActionState(
    keepOnFailure(t, askTutor, "tutor.err.lost"),
    initialAuthState,
  );
  const [question, setQuestion] = useState("");
  const [clearedFor, setClearedFor] = useState<object | null>(null);
  if (state.done && clearedFor !== state) {
    setClearedFor(state);
    setQuestion("");
  }
  const citations = parseCitations(state.data?.citations_json);
  const usedToday = Math.max(status.questions_today, Number(state.data?.questions_today ?? 0));
  const limitReached = usedToday >= status.student_daily_limit;
  const id = "tutor-ask";
  return (
    <div className="flex flex-col gap-4">
      <form action={formAction} noValidate className="flex flex-col gap-3">
        <input type="hidden" name="student_id" value={studentId} />
        <div className="grid gap-3 sm:grid-cols-2">
          <FormField id={`${id}-subject`} label={t("tutor.subject")}>
            <select name="subject_id" className={fieldClass} defaultValue="">
              <option value="">{t("tutor.allSubjects")}</option>
              {status.subjects.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </FormField>
          <FormField id={`${id}-lang`} label={t("tutor.language")}>
            <select name="lang" className={fieldClass} defaultValue="">
              <option value="">{t("tutor.langAuto")}</option>
              <option value="en">{t("tutor.langEn")}</option>
              <option value="ur">{t("tutor.langUr")}</option>
            </select>
          </FormField>
        </div>
        <FormField
          id={`${id}-question`}
          label={t("tutor.question")}
          hint={t("tutor.questionHint", { count: String(question.length) })}
          error={state.fields?.question}
        >
          <textarea
            name="question"
            dir="auto"
            rows={3}
            maxLength={500}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder={t("tutor.questionPlaceholder")}
            className={cn(fieldClass, "h-auto py-2 leading-relaxed")}
            {...fieldAria(`${id}-question`, state.fields?.question)}
          />
        </FormField>
        <StateNote state={state} />
        {limitReached && !state.error ? (
          <p role="status" className="rounded-md bg-danger px-3 py-2 text-sm text-danger-foreground">
            {t("tutor.err.limit")}
          </p>
        ) : null}
        <Button
          type="submit"
          disabled={pending || limitReached || question.trim().length < 3}
          className="min-h-11 self-start"
        >
          {pending ? t("tutor.asking") : t("tutor.ask")}
        </Button>
      </form>
      {state.done && state.data ? (
        <div
          role="status"
          data-testid="tutor-answer"
          data-outcome={state.data.outcome}
          className="rounded-xl border bg-background p-4 [overflow-wrap:anywhere]"
        >
          <p dir="auto" className="text-base leading-relaxed">
            {state.data.answer}
          </p>
          {citations.length > 0 ? (
            <div className="mt-3 border-t pt-3">
              <p className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                {t("tutor.fromMaterial")}
              </p>
              <ul className="mt-1 flex flex-col gap-1 text-sm">
                {citations.map((c) => (
                  <li key={`${c.kind}-${c.id}`} data-testid="tutor-citation">
                    <span className="font-medium">{c.title}</span>{" "}
                    <span className="text-muted-foreground">
                      · {c.subject_name} · {t(CITATION_KIND_KEYS[c.kind] ?? "tutor.citation.lesson")}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <p className="mt-3 text-xs text-muted-foreground">
            {t("tutor.todayCount", {
              count: state.data.questions_today ?? "",
              limit: state.data.student_daily_limit ?? "",
            })}
          </p>
        </div>
      ) : null}
    </div>
  );
}

/** School off/on switch (aitutor.manage). Two-tap confirm when switching off. */
export function TutorSwitch({ enabled }: { enabled: boolean }) {
  const t = useT();
  const [state, formAction, pending] = useActionState(
    keepOnFailure(t, saveTutorSettings, "tutor.settings.errLost"),
    initialAuthState,
  );
  const [confirming, setConfirming] = useState(false);
  return (
    <div className="flex flex-col gap-2">
      <StateNote state={state} />
      {state.done ? (
        <p role="status" className="text-xs font-medium text-muted-foreground">
          {t("tutor.settings.saved")}
        </p>
      ) : null}
      {enabled && !confirming ? (
        <Button
          type="button"
          variant="outline"
          className="min-h-11 self-start"
          onClick={() => setConfirming(true)}
          data-testid="tutor-disable"
        >
          {t("tutor.settings.turnOff")}
        </Button>
      ) : (
        <form action={formAction} className="flex flex-wrap items-center gap-2">
          <input type="hidden" name="enabled" value={enabled ? "false" : "true"} />
          {enabled ? (
            <p className="w-full text-sm text-muted-foreground">{t("tutor.settings.turnOffConfirm")}</p>
          ) : null}
          <Button
            type="submit"
            variant={enabled ? "outline" : "default"}
            disabled={pending}
            className="min-h-11"
            data-testid={enabled ? "tutor-disable-confirm" : "tutor-enable"}
          >
            {pending
              ? t("tutor.settings.saving")
              : enabled
                ? t("tutor.settings.turnOffYes")
                : t("tutor.settings.turnOn")}
          </Button>
          {enabled ? (
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              onClick={() => setConfirming(false)}
            >
              {t("tutor.settings.keepOn")}
            </Button>
          ) : null}
        </form>
      )}
    </div>
  );
}
