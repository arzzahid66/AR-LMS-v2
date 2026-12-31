"use client";

import { useT } from "@/components/locale-provider";
import { useMemo, useState } from "react";
import { FormAlert, useAuthForm } from "@/components/auth/form-bits";
import { BilingualText } from "@/components/questionbank/bits";
import { ActionButton } from "@/components/school/action-button";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { FormField, fieldAria } from "@/components/ui/form-field";
import { keepOnFailure } from "@/lib/fee-desk/offline";
import { saveQuiz, transitionQuiz } from "@/lib/onlineexams/actions";
import {
  publishAtLocal,
  quizSchema,
  type ApprovedQuestion,
  type Quiz,
} from "@/lib/onlineexams/rules";
import { cn } from "@/lib/utils";

/**
 * Build a quiz for the chosen class + subject, or edit the draft passed in.
 * Questions are ticked from the approved MCQ/true-false list (answer key
 * stripped server-side before it reaches this screen); the live line counts
 * picked questions and marks. A new quiz is a draft until published.
 */
export function QuizForm({
  classId,
  subjectId,
  approved,
  quiz,
}: {
  classId: string;
  subjectId: string;
  approved: ApprovedQuestion[];
  quiz?: Quiz;
}) {
  const t = useT();
  const schema = useMemo(() => quizSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(
    keepOnFailure(t, saveQuiz, "oe.err.lost"),
    schema,
  );
  const [picked, setPicked] = useState<ReadonlySet<string>>(
    () => new Set((quiz?.questions ?? []).map((q) => q.question_id)),
  );
  const id = quiz ? `oe-quiz-${quiz.id}` : "oe-quiz-new";
  const pickedQuestions = approved.filter((q) => picked.has(q.id));
  const totalMarks = pickedQuestions.reduce((sum, q) => sum + q.marks, 0);

  const toggle = (questionId: string, on: boolean) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (on) next.add(questionId);
      else next.delete(questionId);
      return next;
    });

  return (
    <form action={formAction} onSubmit={onSubmit} noValidate className="flex flex-col gap-3">
      <input type="hidden" name="quiz_id" value={quiz?.id ?? ""} />
      {quiz ? (
        // The ordered question list as loaded: the API compares it under the
        // quiz lock and refuses a stale save. It only refreshes when a save
        // succeeds and the page revalidates — a refusal keeps the old list,
        // so a repeat Save keeps refusing.
        <>
          <input
            type="hidden"
            name="expected_question_ids"
            value={JSON.stringify(quiz.questions.map((q) => q.question_id))}
          />
          <input
            type="hidden"
            name="expected_fields"
            value={JSON.stringify({
              title_en: quiz.title_en,
              title_ur: quiz.title_ur,
              instructions_en: quiz.instructions_en,
              instructions_ur: quiz.instructions_ur,
              duration_minutes: quiz.duration_minutes,
              opens_at: quiz.opens_at,
              closes_at: quiz.closes_at,
            })}
          />
        </>
      ) : null}
      <input type="hidden" name="class_id" value={classId} />
      <input type="hidden" name="subject_id" value={subjectId} />
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField id={`${id}-title-en`} label={t("oe.titleEn")} hint={t("oe.titleHint")} error={errors.title_en}>
          <input
            name="title_en"
            dir="auto"
            defaultValue={quiz?.title_en ?? ""}
            className={fieldClass}
            {...fieldAria(`${id}-title-en`, errors.title_en)}
          />
        </FormField>
        <FormField id={`${id}-title-ur`} label={t("oe.titleUr")} error={errors.title_ur}>
          <input
            name="title_ur"
            dir="rtl"
            lang="ur"
            defaultValue={quiz?.title_ur ?? ""}
            className={fieldClass}
            {...fieldAria(`${id}-title-ur`, errors.title_ur)}
          />
        </FormField>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField id={`${id}-inst-en`} label={t("oe.instructionsEn")} error={errors.instructions_en}>
          <textarea
            name="instructions_en"
            dir="auto"
            rows={2}
            defaultValue={quiz?.instructions_en ?? ""}
            className={cn(fieldClass, "h-auto py-2 leading-relaxed")}
            {...fieldAria(`${id}-inst-en`, errors.instructions_en)}
          />
        </FormField>
        <FormField id={`${id}-inst-ur`} label={t("oe.instructionsUr")} error={errors.instructions_ur}>
          <textarea
            name="instructions_ur"
            dir="rtl"
            lang="ur"
            rows={2}
            defaultValue={quiz?.instructions_ur ?? ""}
            className={cn(fieldClass, "h-auto py-2 leading-relaxed")}
            {...fieldAria(`${id}-inst-ur`, errors.instructions_ur)}
          />
        </FormField>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <FormField id={`${id}-duration`} label={t("oe.duration")} hint={t("oe.durationHint")} error={errors.duration_minutes}>
          <input
            name="duration_minutes"
            type="number"
            inputMode="numeric"
            min={1}
            max={180}
            defaultValue={quiz?.duration_minutes ?? 15}
            className={fieldClass}
            {...fieldAria(`${id}-duration`, errors.duration_minutes)}
          />
        </FormField>
        <FormField id={`${id}-opens`} label={t("oe.opensAt")} error={errors.opens_at}>
          <input
            name="opens_at"
            type="datetime-local"
            defaultValue={quiz?.opens_at ? publishAtLocal(quiz.opens_at) : ""}
            className={fieldClass}
            {...fieldAria(`${id}-opens`, errors.opens_at)}
          />
        </FormField>
        <FormField id={`${id}-closes`} label={t("oe.closesAt")} hint={t("oe.windowHint")} error={errors.closes_at}>
          <input
            name="closes_at"
            type="datetime-local"
            defaultValue={quiz?.closes_at ? publishAtLocal(quiz.closes_at) : ""}
            className={fieldClass}
            {...fieldAria(`${id}-closes`, errors.closes_at)}
          />
        </FormField>
      </div>

      <fieldset className="flex flex-col gap-2">
        <legend className="text-sm font-medium">{t("oe.pickQuestions")}</legend>
        <p className="text-xs text-muted-foreground">{t("oe.pickHint")}</p>
        {approved.length === 0 ? (
          <p role="status" className="rounded-xl border border-s-4 border-s-primary bg-card p-4 text-sm shadow-sm">
            {t("oe.noApproved")}
          </p>
        ) : (
          <ol className="flex max-h-[28rem] flex-col gap-2 overflow-y-auto pe-1">
            {approved.map((question) => (
              <li key={question.id} className="rounded-xl border bg-background">
                <label className="flex min-h-11 cursor-pointer items-start gap-3 p-3">
                  <input
                    type="checkbox"
                    name="question_ids"
                    value={question.id}
                    checked={picked.has(question.id)}
                    onChange={(event) => toggle(question.id, event.target.checked)}
                    className="mt-1 size-5 shrink-0"
                  />
                  <span className="min-w-0 flex-1">
                    <BilingualText
                      en={question.text_en}
                      ur={question.text_ur}
                      className="break-words text-sm font-medium"
                    />
                    <span className="mt-1 flex flex-wrap gap-x-2 text-xs text-muted-foreground">
                      {question.topic ? <span>{question.topic}</span> : null}
                      <span>{question.qtype === "mcq" ? "MCQ" : `${t("oe.true")} / ${t("oe.false")}`}</span>
                      <span>{t("oe.marksEach", { marks: String(question.marks) })}</span>
                    </span>
                    {question.qtype === "mcq" ? (
                      <span className="mt-1 block text-xs text-muted-foreground">
                        {question.options
                          .map((o) => `${o.key}. ${o.text_en ?? o.text_ur ?? ""}`)
                          .join("  ·  ")}
                      </span>
                    ) : null}
                  </span>
                </label>
              </li>
            ))}
          </ol>
        )}
        {errors.question_ids ? (
          <p role="alert" className="text-sm text-danger-foreground">
            {errors.question_ids}
          </p>
        ) : null}
        <p role="status" className="text-sm font-medium">
          {t("oe.selectedLine", { count: String(pickedQuestions.length), marks: String(totalMarks) })}
        </p>
      </fieldset>

      <FormAlert message={formError} />
      {state.done ? (
        <p role="status" className="text-sm font-medium text-primary">
          {t("oe.saved")}
        </p>
      ) : null}
      <Button type="submit" disabled={pending} className="min-h-11 self-start px-6">
        {pending ? t("oe.saving") : t("oe.saveQuiz")}
      </Button>
    </form>
  );
}

/**
 * Publish / unpublish / close for one quiz, each behind the two-tap confirm
 * (publish reaches parents; close ends new attempts). Only the moves the
 * quiz's state allows are offered; the API guards them again (unpublish
 * after an attempt answers plainly).
 */
export function QuizTransitions({ quiz }: { quiz: Quiz }) {
  const t = useT();
  if (quiz.status === "closed") {
    return <p className="text-sm text-muted-foreground">{t("oe.closedNote")}</p>;
  }
  const moves =
    quiz.status === "draft"
      ? [{ move: "publish", label: t("oe.publish"), hint: t("oe.publishHint"), variant: "default" as const }]
      : [
          { move: "unpublish", label: t("oe.unpublish"), hint: t("oe.unpublishHint"), variant: "outline" as const },
          { move: "close", label: t("oe.close"), hint: t("oe.closeHint"), variant: "outline" as const },
        ];
  return (
    <div className="flex flex-col gap-3">
      {moves.map((entry) => (
        <div key={entry.move} className="flex flex-col gap-1">
          <div className="flex">
            <ActionButton
              action={transitionQuiz}
              fields={{ quiz_id: quiz.id, move: entry.move }}
              label={entry.label}
              variant={entry.variant}
              confirm
              lostMessage="oe.err.lost"
            />
          </div>
          <p className="text-xs text-muted-foreground">{entry.hint}</p>
        </div>
      ))}
    </div>
  );
}
