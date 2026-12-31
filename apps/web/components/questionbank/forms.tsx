"use client";

import { useT } from "@/components/locale-provider";
import { useMemo, useState } from "react";
import { z } from "zod";
import { FormAlert, useAuthForm } from "@/components/auth/form-bits";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { FormField, fieldAria } from "@/components/ui/form-field";
import { keepOnFailure } from "@/lib/fee-desk/offline";
import {
  finalizePaper,
  reviewQuestion,
  savePaper,
  saveQuestion,
  transitionQuestion,
} from "@/lib/questionbank/actions";
import {
  OPTION_KEYS,
  QDIFFICULTIES,
  QTYPES,
  paperSchema,
  questionSchema,
  reviewSchema,
  type QbPaperDetail,
  type QbQuestion,
  type QType,
} from "@/lib/questionbank/rules";
import type { SyllabusPickers } from "@/lib/syllabus/rules";
import { cn } from "@/lib/utils";

const emptySchema = z.object({}).passthrough();
const areaClass = cn(fieldClass, "h-auto py-2 leading-relaxed");

function ClassSubjectFields({
  id,
  pickers,
  classId,
  setClassId,
  subjectId,
  setSubjectId,
  fixed,
  errors,
}: {
  id: string;
  pickers: SyllabusPickers;
  classId: string;
  setClassId: (v: string) => void;
  subjectId: string;
  setSubjectId: (v: string) => void;
  fixed?: { className: string; subjectName: string };
  errors: Record<string, string>;
}) {
  const t = useT();
  const cls = pickers.classes.find((c) => c.id === classId);
  const subjects = cls ? pickers.subjects.filter((s) => cls.subjectIds.includes(s.id)) : pickers.subjects;
  if (fixed) {
    return (
      <p className="text-sm font-medium">
        {fixed.className} · {fixed.subjectName}
      </p>
    );
  }
  return (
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
  );
}

type OptionState = { text_en: string; text_ur: string };

/** Add a question, or edit a draft / sent-back one (class + subject fixed). */
export function QuestionForm({
  pickers,
  question,
  defaultClassId,
  defaultSubjectId,
}: {
  pickers: SyllabusPickers;
  question?: QbQuestion;
  defaultClassId?: string;
  defaultSubjectId?: string;
}) {
  const t = useT();
  const schema = useMemo(() => questionSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(
    keepOnFailure(t, saveQuestion, "qb.err.lost"),
    schema,
  );
  const firstClass = question?.class_id ?? defaultClassId ?? pickers.classes[0]?.id ?? "";
  const [classId, setClassId] = useState(firstClass);
  const [subjectId, setSubjectId] = useState(() => {
    if (question) return question.subject_id;
    const cls = pickers.classes.find((c) => c.id === firstClass);
    const taught = pickers.subjects.filter((s) => cls?.subjectIds.includes(s.id));
    return taught.some((s) => s.id === defaultSubjectId) ? (defaultSubjectId as string) : (taught[0]?.id ?? "");
  });
  const [qtype, setQtype] = useState<QType>(question?.qtype ?? "mcq");
  const [options, setOptions] = useState<OptionState[]>(() =>
    question && question.options.length > 0
      ? question.options.map((o) => ({ text_en: o.text_en ?? "", text_ur: o.text_ur ?? "" }))
      : [
          { text_en: "", text_ur: "" },
          { text_en: "", text_ur: "" },
          { text_en: "", text_ur: "" },
          { text_en: "", text_ur: "" },
        ],
  );
  const [correct, setCorrect] = useState(question?.correct_option ?? "A");
  const id = question ? `qb-q-${question.id}` : "qb-q-new";
  const setOption = (index: number, patch: Partial<OptionState>) =>
    setOptions((prev) => prev.map((o, i) => (i === index ? { ...o, ...patch } : o)));

  return (
    <form action={formAction} onSubmit={onSubmit} noValidate className="flex flex-col gap-3">
      <input type="hidden" name="question_id" value={question?.id ?? ""} />
      {question ? (
        <>
          <input type="hidden" name="class_id" value={question.class_id} />
          <input type="hidden" name="subject_id" value={question.subject_id} />
        </>
      ) : null}
      <input type="hidden" name="options_json" value={JSON.stringify(qtype === "mcq" ? options : [])} />
      <input type="hidden" name="correct_option" value={qtype === "short" || qtype === "long" ? "" : correct} />
      <ClassSubjectFields
        id={id}
        pickers={pickers}
        classId={classId}
        setClassId={setClassId}
        subjectId={subjectId}
        setSubjectId={setSubjectId}
        fixed={question ? { className: question.class_name, subjectName: question.subject_name } : undefined}
        errors={errors}
      />
      <div className="grid gap-3 sm:grid-cols-3">
        <FormField id={`${id}-topic`} label={t("qb.topic")} hint={t("qb.topicHint")} error={errors.topic}>
          <input
            name="topic"
            dir="auto"
            defaultValue={question?.topic ?? ""}
            className={fieldClass}
            {...fieldAria(`${id}-topic`, errors.topic)}
          />
        </FormField>
        <FormField id={`${id}-type`} label={t("qb.type")} error={errors.qtype}>
          <select
            name="qtype"
            value={qtype}
            onChange={(e) => {
              const next = e.target.value as QType;
              setQtype(next);
              setCorrect(next === "true_false" ? "true" : "A");
            }}
            className={fieldClass}
            {...fieldAria(`${id}-type`, errors.qtype)}
          >
            {QTYPES.map((type) => (
              <option key={type} value={type}>
                {t(`qb.qtype.${type}`)}
              </option>
            ))}
          </select>
        </FormField>
        <div className="grid grid-cols-2 gap-3">
          <FormField id={`${id}-difficulty`} label={t("qb.difficulty")} error={errors.difficulty}>
            <select
              name="difficulty"
              defaultValue={question?.difficulty ?? "medium"}
              className={fieldClass}
              {...fieldAria(`${id}-difficulty`, errors.difficulty)}
            >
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
              defaultValue={question?.marks ?? 1}
              className={fieldClass}
              {...fieldAria(`${id}-marks`, errors.marks)}
            />
          </FormField>
        </div>
      </div>
      <FormField id={`${id}-text-en`} label={t("qb.textEn")} hint={t("qb.textHint")} error={errors.text_en}>
        <textarea
          name="text_en"
          dir="auto"
          rows={2}
          defaultValue={question?.text_en ?? ""}
          className={areaClass}
          {...fieldAria(`${id}-text-en`, errors.text_en)}
        />
      </FormField>
      <FormField id={`${id}-text-ur`} label={t("qb.textUr")} error={errors.text_ur}>
        <textarea
          name="text_ur"
          dir="rtl"
          lang="ur"
          rows={2}
          defaultValue={question?.text_ur ?? ""}
          className={areaClass}
          {...fieldAria(`${id}-text-ur`, errors.text_ur)}
        />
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
                    <input
                      dir="auto"
                      {...fieldAria(`${id}-opt-${key}-en`)}
                      value={option.text_en}
                      onChange={(e) => setOption(index, { text_en: e.target.value })}
                      className={fieldClass}
                    />
                  </FormField>
                  <FormField id={`${id}-opt-${key}-ur`} label={t("qb.optionUr", { key })}>
                    <input
                      dir="rtl"
                      lang="ur"
                      {...fieldAria(`${id}-opt-${key}-ur`)}
                      value={option.text_ur}
                      onChange={(e) => setOption(index, { text_ur: e.target.value })}
                      className={fieldClass}
                    />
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
            <Button
              type="button"
              variant="outline"
              className="min-h-11 self-start"
              onClick={() => setOptions((prev) => [...prev, { text_en: "", text_ur: "" }])}
            >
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

      {qtype === "short" || qtype === "long" ? (
        <>
          <FormField id={`${id}-model-en`} label={t("qb.modelEn")} hint={t("qb.modelHint")} error={errors.model_answer_en}>
            <textarea
              name="model_answer_en"
              dir="auto"
              rows={3}
              defaultValue={question?.model_answer_en ?? ""}
              className={areaClass}
              {...fieldAria(`${id}-model-en`, errors.model_answer_en)}
            />
          </FormField>
          <FormField id={`${id}-model-ur`} label={t("qb.modelUr")} error={errors.model_answer_ur}>
            <textarea
              name="model_answer_ur"
              dir="rtl"
              lang="ur"
              rows={3}
              defaultValue={question?.model_answer_ur ?? ""}
              className={areaClass}
              {...fieldAria(`${id}-model-ur`, errors.model_answer_ur)}
            />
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
        {pending ? t("qb.saving") : t("qb.saveQuestion")}
      </Button>
    </form>
  );
}

/** Send for approval / take back to draft. */
export function TransitionForm({ question, move }: { question: QbQuestion; move: "submit" | "withdraw" }) {
  const t = useT();
  const { formAction, pending, formError } = useAuthForm(
    keepOnFailure(t, transitionQuestion, "qb.err.lost"),
    emptySchema,
  );
  return (
    <form action={formAction} className="flex flex-col gap-2">
      <input type="hidden" name="question_id" value={question.id} />
      <input type="hidden" name="move" value={move} />
      <Button type="submit" variant={move === "submit" ? "default" : "outline"} disabled={pending} className="min-h-11">
        {t(move === "submit" ? "qb.submit" : "qb.withdraw")}
      </Button>
      <FormAlert message={formError} />
    </form>
  );
}

/** Approve, or send back with the note the author will read. */
export function ReviewForm({ question }: { question: QbQuestion }) {
  const t = useT();
  const schema = useMemo(() => reviewSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(
    keepOnFailure(t, reviewQuestion, "qb.err.lost"),
    schema,
  );
  const [decision, setDecision] = useState<"approve" | "reject">("approve");
  const id = `qb-review-${question.id}`;
  return (
    <form action={formAction} onSubmit={onSubmit} noValidate className="flex flex-col gap-3">
      <input type="hidden" name="question_id" value={question.id} />
      <fieldset className="flex flex-wrap gap-4">
        <legend className="sr-only">{t("qb.tab.review")}</legend>
        {(["approve", "reject"] as const).map((value) => (
          <label key={value} className="flex min-h-11 cursor-pointer items-center gap-2 text-sm font-medium">
            <input
              type="radio"
              name="decision"
              value={value}
              checked={decision === value}
              onChange={() => setDecision(value)}
              className="size-5 accent-[var(--primary)]"
            />
            {t(value === "approve" ? "qb.approve" : "qb.reject")}
          </label>
        ))}
      </fieldset>
      <FormField
        id={`${id}-note`}
        label={decision === "reject" ? t("qb.rejectNote") : t("qb.approveNote")}
        error={errors.note}
      >
        <textarea
          name="note"
          dir="auto"
          rows={2}
          className={areaClass}
          {...fieldAria(`${id}-note`, errors.note)}
        />
      </FormField>
      <FormAlert message={formError} />
      {state.done ? (
        <p role="status" className="text-sm font-medium text-primary">
          {t("qb.saved")}
        </p>
      ) : null}
      <Button type="submit" disabled={pending} className="min-h-11 self-start px-6">
        {t(decision === "approve" ? "qb.approve" : "qb.reject")}
      </Button>
    </form>
  );
}

/** Make a new paper (opens the composer), or edit a draft paper's details. */
export function PaperForm({
  base,
  pickers,
  paper,
  defaultClassId,
  defaultSubjectId,
}: {
  base: string;
  pickers: SyllabusPickers;
  paper?: QbPaperDetail;
  defaultClassId?: string;
  defaultSubjectId?: string;
}) {
  const t = useT();
  const schema = useMemo(() => paperSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(
    keepOnFailure(t, savePaper, "qb.err.lost"),
    schema,
  );
  const firstClass = paper?.class_id ?? defaultClassId ?? pickers.classes[0]?.id ?? "";
  const [classId, setClassId] = useState(firstClass);
  const [subjectId, setSubjectId] = useState(() => {
    if (paper) return paper.subject_id;
    const cls = pickers.classes.find((c) => c.id === firstClass);
    const taught = pickers.subjects.filter((s) => cls?.subjectIds.includes(s.id));
    return taught.some((s) => s.id === defaultSubjectId) ? (defaultSubjectId as string) : (taught[0]?.id ?? "");
  });
  const id = paper ? `qb-paper-${paper.id}` : "qb-paper-new";
  return (
    <form action={formAction} onSubmit={onSubmit} noValidate className="flex flex-col gap-3">
      <input type="hidden" name="base" value={base} />
      <input type="hidden" name="paper_id" value={paper?.id ?? ""} />
      {paper ? (
        <>
          <input type="hidden" name="class_id" value={paper.class_id} />
          <input type="hidden" name="subject_id" value={paper.subject_id} />
          <input
            type="hidden"
            name="expected_fields"
            value={JSON.stringify({
              title: paper.title,
              exam_label: paper.exam_label,
              duration_minutes: paper.duration_minutes,
              instructions_en: paper.instructions_en,
              instructions_ur: paper.instructions_ur,
            })}
          />
        </>
      ) : null}
      <ClassSubjectFields
        id={id}
        pickers={pickers}
        classId={classId}
        setClassId={setClassId}
        subjectId={subjectId}
        setSubjectId={setSubjectId}
        fixed={paper ? { className: paper.class_name, subjectName: paper.subject_name } : undefined}
        errors={errors}
      />
      <FormField id={`${id}-title`} label={t("qb.paperTitle")} error={errors.title}>
        <input
          name="title"
          dir="auto"
          defaultValue={paper?.title ?? ""}
          className={fieldClass}
          {...fieldAria(`${id}-title`, errors.title)}
        />
      </FormField>
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField id={`${id}-exam`} label={t("qb.examLabel")} hint={t("qb.examLabelHint")} error={errors.exam_label}>
          <input
            name="exam_label"
            dir="auto"
            defaultValue={paper?.exam_label ?? ""}
            className={fieldClass}
            {...fieldAria(`${id}-exam`, errors.exam_label)}
          />
        </FormField>
        <FormField id={`${id}-duration`} label={t("qb.duration")} error={errors.duration_minutes}>
          <input
            name="duration_minutes"
            type="number"
            min={5}
            max={600}
            inputMode="numeric"
            defaultValue={paper?.duration_minutes ?? ""}
            className={fieldClass}
            {...fieldAria(`${id}-duration`, errors.duration_minutes)}
          />
        </FormField>
      </div>
      <FormField id={`${id}-ins-en`} label={t("qb.instructionsEn")} error={errors.instructions_en}>
        <textarea
          name="instructions_en"
          dir="auto"
          rows={2}
          defaultValue={paper?.instructions_en ?? ""}
          className={areaClass}
          {...fieldAria(`${id}-ins-en`, errors.instructions_en)}
        />
      </FormField>
      <FormField id={`${id}-ins-ur`} label={t("qb.instructionsUr")} error={errors.instructions_ur}>
        <textarea
          name="instructions_ur"
          dir="rtl"
          lang="ur"
          rows={2}
          defaultValue={paper?.instructions_ur ?? ""}
          className={areaClass}
          {...fieldAria(`${id}-ins-ur`, errors.instructions_ur)}
        />
      </FormField>
      <FormAlert message={formError} />
      {state.done ? (
        <p role="status" className="text-sm font-medium text-primary">
          {t("qb.saved")}
        </p>
      ) : null}
      <Button type="submit" disabled={pending} className="min-h-11 self-start px-6">
        {pending ? t("qb.saving") : paper ? t("qb.savePaper") : t("qb.createPaper")}
      </Button>
    </form>
  );
}

/** Lock a draft paper as final. */
export function FinalizeForm({ paperId }: { paperId: string }) {
  const t = useT();
  const { formAction, pending, formError } = useAuthForm(keepOnFailure(t, finalizePaper, "qb.err.lost"), emptySchema);
  return (
    <form action={formAction} className="flex flex-col gap-2">
      <input type="hidden" name="paper_id" value={paperId} />
      <p className="text-sm text-muted-foreground">{t("qb.finalizeHint")}</p>
      <Button type="submit" disabled={pending} className="min-h-11 self-start px-6">
        {t("qb.finalize")}
      </Button>
      <FormAlert message={formError} />
    </form>
  );
}
