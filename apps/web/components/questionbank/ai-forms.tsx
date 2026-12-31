"use client";

import { useT } from "@/components/locale-provider";
import { useMemo, useState } from "react";
import { FormAlert, useAuthForm } from "@/components/auth/form-bits";
import { ActionButton } from "@/components/school/action-button";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { FormField, fieldAria } from "@/components/ui/form-field";
import { keepOnFailure } from "@/lib/fee-desk/offline";
import { decideAiDraft, generateAiDrafts, saveAiDraft } from "@/lib/questionbank/ai-actions";
import {
  AI_QTYPES,
  AI_TEXT_MAX,
  aiGenerateSchema,
  type AiDraft,
  type AiQType,
} from "@/lib/questionbank/ai-rules";
import { OPTION_KEYS, QDIFFICULTIES, questionSchema } from "@/lib/questionbank/rules";
import type { SyllabusPickers } from "@/lib/syllabus/rules";
import { cn } from "@/lib/utils";

const areaClass = cn(fieldClass, "h-auto py-2 leading-relaxed");

export type AiLessonChoice = {
  id: string;
  class_id: string;
  subject_id: string;
  title_en: string | null;
  title_ur: string | null;
  status: string;
};

/**
 * Make draft questions: pick class + subject (narrowed to the teacher's own
 * slots by the caller), then paste lesson text or pick a lesson of that
 * class + subject. `lessons` is null when lessons are not switched on for
 * the school — paste still works. Nothing is stored on the phone: a dropped
 * connection keeps the typed text on this screen and says so plainly.
 */
export function AiGenerateForm({
  pickers,
  lessons,
  defaultClassId,
  defaultSubjectId,
}: {
  pickers: SyllabusPickers;
  lessons: AiLessonChoice[] | null;
  defaultClassId?: string;
  defaultSubjectId?: string;
}) {
  const t = useT();
  const schema = useMemo(() => aiGenerateSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(
    keepOnFailure(t, generateAiDrafts, "qb.ai.err.lost"),
    schema,
  );
  const firstClass = defaultClassId ?? pickers.classes[0]?.id ?? "";
  const [classId, setClassId] = useState(firstClass);
  const [subjectId, setSubjectId] = useState(() => {
    const cls = pickers.classes.find((c) => c.id === firstClass);
    const taught = pickers.subjects.filter((s) => cls?.subjectIds.includes(s.id));
    return taught.some((s) => s.id === defaultSubjectId) ? (defaultSubjectId as string) : (taught[0]?.id ?? "");
  });
  const [source, setSource] = useState<"text" | "lesson">("text");
  const [text, setText] = useState("");
  const [types, setTypes] = useState<AiQType[]>([...AI_QTYPES]);
  const id = "qb-ai-new";
  const cls = pickers.classes.find((c) => c.id === classId);
  const subjects = cls ? pickers.subjects.filter((s) => cls.subjectIds.includes(s.id)) : pickers.subjects;
  const lessonChoices = (lessons ?? []).filter(
    (lesson) => lesson.class_id === classId && lesson.subject_id === subjectId && lesson.status !== "archived",
  );

  // After a successful run the pasted text is cleared: it is never kept.
  // (Adjusting state during render, the React-docs pattern for this.)
  const [clearedFor, setClearedFor] = useState<object | null>(null);
  if (state.done && clearedFor !== state) {
    setClearedFor(state);
    setText("");
  }

  return (
    <form action={formAction} onSubmit={onSubmit} noValidate className="flex flex-col gap-3">
      <input type="hidden" name="source" value={source} />
      <input type="hidden" name="qtypes_json" value={JSON.stringify(types)} />
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField id={`${id}-class`} label={t("qb.class")} error={errors.class_id}>
          <select
            name="class_id"
            value={classId}
            onChange={(e) => {
              const next = e.target.value;
              setClassId(next);
              const nextCls = pickers.classes.find((c) => c.id === next);
              const taught = pickers.subjects.filter((s) => nextCls?.subjectIds.includes(s.id));
              if (!taught.some((s) => s.id === subjectId)) setSubjectId(taught[0]?.id ?? "");
            }}
            className={fieldClass}
            {...fieldAria(`${id}-class`, errors.class_id)}
          >
            {pickers.classes.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </FormField>
        <FormField id={`${id}-subject`} label={t("qb.subject")} error={errors.subject_id}>
          <select
            name="subject_id"
            value={subjectId}
            onChange={(e) => setSubjectId(e.target.value)}
            className={fieldClass}
            {...fieldAria(`${id}-subject`, errors.subject_id)}
          >
            {subjects.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </FormField>
      </div>
      <FormField id={`${id}-topic`} label={t("qb.topic")} hint={t("qb.topicHint")} error={errors.topic}>
        <input name="topic" dir="auto" className={fieldClass} {...fieldAria(`${id}-topic`, errors.topic)} />
      </FormField>

      <fieldset className="flex flex-col gap-2">
        <legend className="text-sm font-medium">{t("qb.ai.source")}</legend>
        <div className="flex flex-wrap gap-4">
          {(["text", "lesson"] as const).map((value) => (
            <label key={value} className="flex min-h-11 cursor-pointer items-center gap-2 text-sm font-medium">
              <input
                type="radio"
                name="source_pick"
                value={value}
                checked={source === value}
                onChange={() => setSource(value)}
                className="size-5 accent-[var(--primary)]"
              />
              {t(value === "text" ? "qb.ai.sourceText" : "qb.ai.sourceLesson")}
            </label>
          ))}
        </div>
      </fieldset>

      {source === "text" ? (
        <>
          <input type="hidden" name="lesson_id" value="" />
          <FormField id={`${id}-text`} label={t("qb.ai.text")} hint={t("qb.ai.textHint")} error={errors.source_text}>
            <textarea
              name="source_text"
              dir="auto"
              rows={8}
              maxLength={AI_TEXT_MAX}
              value={text}
              onChange={(e) => setText(e.target.value)}
              className={areaClass}
              {...fieldAria(`${id}-text`, errors.source_text)}
            />
          </FormField>
          <p role="status" className="text-xs text-muted-foreground">
            {t("qb.ai.textCount", { count: String(text.trim().length) })}
          </p>
        </>
      ) : (
        <>
          <input type="hidden" name="source_text" value="" />
          {lessons === null ? (
            <p role="status" className="rounded-lg bg-warning px-3 py-2 text-sm text-warning-foreground">
              {t("qb.ai.lessonOff")}
            </p>
          ) : lessonChoices.length === 0 ? (
            <p role="status" className="rounded-lg bg-warning px-3 py-2 text-sm text-warning-foreground">
              {t("qb.ai.lessonNone")}
            </p>
          ) : (
            <FormField id={`${id}-lesson`} label={t("qb.ai.lesson")} hint={t("qb.ai.lessonHint")} error={errors.lesson_id}>
              <select name="lesson_id" className={fieldClass} {...fieldAria(`${id}-lesson`, errors.lesson_id)}>
                {lessonChoices.map((lesson) => (
                  <option key={lesson.id} value={lesson.id}>
                    {lesson.title_en || lesson.title_ur || lesson.id}
                  </option>
                ))}
              </select>
            </FormField>
          )}
          {lessons === null || lessonChoices.length === 0 ? <input type="hidden" name="lesson_id" value="" /> : null}
        </>
      )}

      <fieldset className="flex flex-col gap-2">
        <legend className="text-sm font-medium">{t("qb.ai.types")}</legend>
        <p className="text-xs text-muted-foreground">{t("qb.ai.typesHint")}</p>
        <div className="flex flex-wrap gap-4">
          {AI_QTYPES.map((type) => (
            <label key={type} className="flex min-h-11 cursor-pointer items-center gap-2 text-sm font-medium">
              <input
                type="checkbox"
                checked={types.includes(type)}
                onChange={(e) =>
                  setTypes((prev) => (e.target.checked ? [...prev, type] : prev.filter((x) => x !== type)))
                }
                className="size-5 accent-[var(--primary)]"
              />
              {t(`qb.qtype.${type}`)}
            </label>
          ))}
        </div>
        {errors.qtypes_json ? (
          <p role="alert" className="text-sm font-medium text-danger-foreground">
            {errors.qtypes_json}
          </p>
        ) : null}
      </fieldset>

      <div className="grid grid-cols-3 gap-3">
        <FormField id={`${id}-count`} label={t("qb.ai.count")} hint={t("qb.ai.countHint")} error={errors.count}>
          <input
            name="count"
            type="number"
            min={1}
            max={20}
            inputMode="numeric"
            defaultValue={10}
            className={fieldClass}
            {...fieldAria(`${id}-count`, errors.count)}
          />
        </FormField>
        <FormField id={`${id}-difficulty`} label={t("qb.difficulty")} error={errors.difficulty}>
          <select name="difficulty" defaultValue="easy" className={fieldClass} {...fieldAria(`${id}-difficulty`, errors.difficulty)}>
            {QDIFFICULTIES.map((d) => (
              <option key={d} value={d}>
                {t(`qb.difficulty.${d}`)}
              </option>
            ))}
          </select>
        </FormField>
        <FormField id={`${id}-marks`} label={t("qb.marks")} error={errors.marks}>
          <input
            name="marks"
            type="number"
            min={1}
            max={100}
            inputMode="numeric"
            defaultValue={1}
            className={fieldClass}
            {...fieldAria(`${id}-marks`, errors.marks)}
          />
        </FormField>
      </div>

      <FormAlert message={formError} />
      {state.done ? (
        <p role="status" className="text-sm font-medium text-primary">
          {t("qb.ai.generated", { count: state.data?.made ?? "0" })}
        </p>
      ) : null}
      <Button type="submit" disabled={pending} className="min-h-11 self-start px-6">
        {pending ? t("qb.ai.generating") : t("qb.ai.generate")}
      </Button>
    </form>
  );
}

type OptionState = { text_en: string; text_ur: string };

/** Edit one draft (class + subject fixed; same fields as a bank question). */
export function AiDraftEditForm({
  draft,
  className,
  subjectName,
}: {
  draft: AiDraft;
  className: string;
  subjectName: string;
}) {
  const t = useT();
  const schema = useMemo(() => questionSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(
    keepOnFailure(t, saveAiDraft, "qb.ai.err.lost"),
    schema,
  );
  const [qtype, setQtype] = useState<AiQType>(
    AI_QTYPES.includes(draft.qtype as AiQType) ? (draft.qtype as AiQType) : "short",
  );
  const [options, setOptions] = useState<OptionState[]>(() =>
    draft.options.length > 0
      ? draft.options.map((o) => ({ text_en: o.text_en ?? "", text_ur: o.text_ur ?? "" }))
      : [
          { text_en: "", text_ur: "" },
          { text_en: "", text_ur: "" },
          { text_en: "", text_ur: "" },
          { text_en: "", text_ur: "" },
        ],
  );
  const [correct, setCorrect] = useState(draft.correct_option ?? "A");
  const id = `qb-ai-draft-${draft.id}`;
  const setOption = (index: number, patch: Partial<OptionState>) =>
    setOptions((prev) => prev.map((o, i) => (i === index ? { ...o, ...patch } : o)));

  return (
    <form action={formAction} onSubmit={onSubmit} noValidate className="flex flex-col gap-3">
      <input type="hidden" name="draft_id" value={draft.id} />
      <input type="hidden" name="class_id" value={draft.class_id} />
      <input type="hidden" name="subject_id" value={draft.subject_id} />
      <input type="hidden" name="options_json" value={JSON.stringify(qtype === "mcq" ? options : [])} />
      <input type="hidden" name="correct_option" value={qtype === "short" ? "" : correct} />
      <p className="text-sm font-medium">
        {className} · {subjectName}
      </p>
      <div className="grid gap-3 sm:grid-cols-3">
        <FormField id={`${id}-topic`} label={t("qb.topic")} hint={t("qb.topicHint")} error={errors.topic}>
          <input name="topic" dir="auto" defaultValue={draft.topic} className={fieldClass} {...fieldAria(`${id}-topic`, errors.topic)} />
        </FormField>
        <FormField id={`${id}-type`} label={t("qb.type")} error={errors.qtype}>
          <select
            name="qtype"
            value={qtype}
            onChange={(e) => {
              const next = e.target.value as AiQType;
              setQtype(next);
              setCorrect(next === "true_false" ? "true" : "A");
            }}
            className={fieldClass}
            {...fieldAria(`${id}-type`, errors.qtype)}
          >
            {AI_QTYPES.map((type) => (
              <option key={type} value={type}>
                {t(`qb.qtype.${type}`)}
              </option>
            ))}
          </select>
        </FormField>
        <div className="grid grid-cols-2 gap-3">
          <FormField id={`${id}-difficulty`} label={t("qb.difficulty")} error={errors.difficulty}>
            <select name="difficulty" defaultValue={draft.difficulty} className={fieldClass} {...fieldAria(`${id}-difficulty`, errors.difficulty)}>
              {QDIFFICULTIES.map((d) => (
                <option key={d} value={d}>
                  {t(`qb.difficulty.${d}`)}
                </option>
              ))}
            </select>
          </FormField>
          <FormField id={`${id}-marks`} label={t("qb.marks")} error={errors.marks}>
            <input name="marks" type="number" min={1} max={100} inputMode="numeric" defaultValue={draft.marks} className={fieldClass} {...fieldAria(`${id}-marks`, errors.marks)} />
          </FormField>
        </div>
      </div>
      <FormField id={`${id}-text-en`} label={t("qb.textEn")} hint={t("qb.textHint")} error={errors.text_en}>
        <textarea name="text_en" dir="auto" rows={2} defaultValue={draft.text_en ?? ""} className={areaClass} {...fieldAria(`${id}-text-en`, errors.text_en)} />
      </FormField>
      <FormField id={`${id}-text-ur`} label={t("qb.textUr")} error={errors.text_ur}>
        <textarea name="text_ur" dir="rtl" lang="ur" rows={2} defaultValue={draft.text_ur ?? ""} className={areaClass} {...fieldAria(`${id}-text-ur`, errors.text_ur)} />
      </FormField>

      {qtype === "mcq" ? (
        <fieldset className="flex flex-col gap-3 rounded-xl border bg-card p-3">
          <legend className="px-1 text-sm font-semibold">{t("qb.correctOption")}</legend>
          <p className="text-xs text-muted-foreground">{t("qb.optionsHint")}</p>
          {options.map((option, index) => {
            const key = OPTION_KEYS[index];
            return (
              <div key={key} className="flex flex-col gap-2 rounded-lg border bg-background p-3">
                <div className="flex flex-wrap items-center gap-3">
                  <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm font-medium">
                    <input
                      type="radio"
                      name={`correct_pick_${id}`}
                      value={key}
                      checked={correct === key}
                      onChange={() => setCorrect(key)}
                      className="size-5 accent-[var(--primary)]"
                    />
                    {t("qb.correctMark")} · {key}
                  </label>
                  {options.length > 2 ? (
                    <Button
                      type="button"
                      variant="ghost"
                      className="ms-auto min-h-11"
                      aria-label={t("qb.removeOption", { key })}
                      onClick={() => {
                        setOptions((prev) => prev.filter((_, i) => i !== index));
                        if (correct === key) setCorrect("A");
                      }}
                    >
                      {t("qb.removeOptionBtn")}
                    </Button>
                  ) : null}
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  <FormField id={`${id}-opt-${key}-en`} label={t("qb.optionEn", { key })}>
                    <input dir="auto" {...fieldAria(`${id}-opt-${key}-en`)} value={option.text_en} onChange={(e) => setOption(index, { text_en: e.target.value })} className={fieldClass} />
                  </FormField>
                  <FormField id={`${id}-opt-${key}-ur`} label={t("qb.optionUr", { key })}>
                    <input dir="rtl" lang="ur" {...fieldAria(`${id}-opt-${key}-ur`)} value={option.text_ur} onChange={(e) => setOption(index, { text_ur: e.target.value })} className={fieldClass} />
                  </FormField>
                </div>
              </div>
            );
          })}
          {errors.options_json ? (
            <p role="alert" className="text-sm font-medium text-danger-foreground">
              {errors.options_json}
            </p>
          ) : null}
          {errors.correct_option ? (
            <p role="alert" className="text-sm font-medium text-danger-foreground">
              {errors.correct_option}
            </p>
          ) : null}
          {options.length < 8 ? (
            <Button type="button" variant="outline" className="min-h-11 self-start" onClick={() => setOptions((prev) => [...prev, { text_en: "", text_ur: "" }])}>
              {t("qb.addOption")}
            </Button>
          ) : null}
        </fieldset>
      ) : null}

      {qtype === "true_false" ? (
        <fieldset className="flex flex-col gap-2 rounded-xl border bg-card p-3">
          <legend className="px-1 text-sm font-semibold">{t("qb.correctAnswer")}</legend>
          <div className="flex flex-wrap gap-4">
            {(["true", "false"] as const).map((value) => (
              <label key={value} className="flex min-h-11 cursor-pointer items-center gap-2 text-sm font-medium">
                <input
                  type="radio"
                  name={`correct_pick_${id}`}
                  value={value}
                  checked={correct === value}
                  onChange={() => setCorrect(value)}
                  className="size-5 accent-[var(--primary)]"
                />
                {t(value === "true" ? "qb.true" : "qb.false")}
              </label>
            ))}
          </div>
          {errors.correct_option ? (
            <p role="alert" className="text-sm font-medium text-danger-foreground">
              {errors.correct_option}
            </p>
          ) : null}
        </fieldset>
      ) : null}

      {qtype === "short" ? (
        <>
          <FormField id={`${id}-model-en`} label={t("qb.modelEn")} hint={t("qb.modelHint")} error={errors.model_answer_en}>
            <textarea name="model_answer_en" dir="auto" rows={3} defaultValue={draft.model_answer_en ?? ""} className={areaClass} {...fieldAria(`${id}-model-en`, errors.model_answer_en)} />
          </FormField>
          <FormField id={`${id}-model-ur`} label={t("qb.modelUr")} error={errors.model_answer_ur}>
            <textarea name="model_answer_ur" dir="rtl" lang="ur" rows={3} defaultValue={draft.model_answer_ur ?? ""} className={areaClass} {...fieldAria(`${id}-model-ur`, errors.model_answer_ur)} />
          </FormField>
        </>
      ) : (
        <>
          <input type="hidden" name="model_answer_en" value="" />
          <input type="hidden" name="model_answer_ur" value="" />
        </>
      )}

      <FormAlert message={formError} />
      {state.done ? (
        <p role="status" className="text-sm font-medium text-primary">
          {t("qb.saved")}
        </p>
      ) : null}
      <Button type="submit" disabled={pending} className="min-h-11 self-start px-6">
        {pending ? t("qb.saving") : t("qb.ai.saveDraft")}
      </Button>
    </form>
  );
}

/** Accept into the bank / reject, each behind the two-tap confirm. */
export function AiDraftDecide({ draft }: { draft: AiDraft }) {
  const t = useT();
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        <ActionButton
          action={decideAiDraft}
          fields={{ draft_id: draft.id, move: "accept" }}
          label={t("qb.ai.accept")}
          variant="default"
          confirm
          lostMessage="qb.ai.err.lost"
        />
        <ActionButton
          action={decideAiDraft}
          fields={{ draft_id: draft.id, move: "reject" }}
          label={t("qb.ai.reject")}
          variant="outline"
          confirm
          danger
          lostMessage="qb.ai.err.lost"
        />
      </div>
      <p className="text-xs text-muted-foreground">{t("qb.ai.acceptHint")}</p>
      <p className="text-xs text-muted-foreground">{t("qb.ai.rejectHint")}</p>
    </div>
  );
}
