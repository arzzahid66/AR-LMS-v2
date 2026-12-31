"use client";

import { useT } from "@/components/locale-provider";
import { useMemo } from "react";
import { z } from "zod";
import { FormAlert, useAuthForm } from "@/components/auth/form-bits";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { FormField, fieldAria } from "@/components/ui/form-field";
import { keepOnFailure } from "@/lib/fee-desk/offline";
import { markCovered, reorderTopics, saveTopic, setTopicActive, unmarkCovered } from "@/lib/syllabus/actions";
import { markCoveredSchema, topicSchema, type SyllabusTopic } from "@/lib/syllabus/rules";
import { cn } from "@/lib/utils";

const emptySchema = z.object({}).passthrough();

/** Add a topic to the chosen class + subject, or edit the one passed in. */
export function TopicForm({
  classId,
  subjectId,
  topic,
}: {
  classId: string;
  subjectId: string;
  topic?: SyllabusTopic;
}) {
  const t = useT();
  const schema = useMemo(() => topicSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(
    keepOnFailure(t, saveTopic, "syl.err.lost"),
    schema,
  );
  const id = topic ? `syl-topic-${topic.id}` : "syl-topic-new";
  return (
    <form action={formAction} onSubmit={onSubmit} noValidate className="flex flex-col gap-3">
      <input type="hidden" name="topic_id" value={topic?.id ?? ""} />
      <input type="hidden" name="class_id" value={classId} />
      <input type="hidden" name="subject_id" value={subjectId} />
      <input type="hidden" name="sort_order" value={topic?.sort_order ?? ""} />
      <FormField id={`${id}-title`} label={t("syl.topicTitle")} error={errors.title}>
        <input
          name="title"
          dir="auto"
          defaultValue={topic?.title ?? ""}
          className={fieldClass}
          {...fieldAria(`${id}-title`, errors.title)}
        />
      </FormField>
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField id={`${id}-chapter`} label={t("syl.chapter")} hint={t("syl.chapterHint")} error={errors.chapter}>
          <input
            name="chapter"
            dir="auto"
            defaultValue={topic?.chapter ?? ""}
            className={fieldClass}
            {...fieldAria(`${id}-chapter`, errors.chapter)}
          />
        </FormField>
        <FormField id={`${id}-term`} label={t("syl.term")} hint={t("syl.termHint")} error={errors.term}>
          <input
            name="term"
            dir="auto"
            defaultValue={topic?.term ?? ""}
            className={fieldClass}
            {...fieldAria(`${id}-term`, errors.term)}
          />
        </FormField>
        <FormField id={`${id}-target`} label={t("syl.targetDate")} error={errors.target_date}>
          <input
            name="target_date"
            type="date"
            defaultValue={topic?.target_date ?? ""}
            className={fieldClass}
            {...fieldAria(`${id}-target`, errors.target_date)}
          />
        </FormField>
      </div>
      <FormField id={`${id}-description`} label={t("syl.description")} error={errors.description}>
        <textarea
          name="description"
          dir="auto"
          rows={2}
          defaultValue={topic?.description ?? ""}
          className={cn(fieldClass, "h-auto py-2 leading-relaxed")}
          {...fieldAria(`${id}-description`, errors.description)}
        />
      </FormField>
      <FormAlert message={formError} />
      {state.done ? (
        <p role="status" className="text-sm font-medium text-primary">
          {t("syl.saved")}
        </p>
      ) : null}
      <Button type="submit" disabled={pending} className="min-h-11 self-start px-6">
        {pending ? t("syl.saving") : t("syl.saveTopic")}
      </Button>
    </form>
  );
}

/** Switch one topic on/off (off = kept in the plan, hidden from parents). */
export function TopicActiveForm({ topic }: { topic: SyllabusTopic }) {
  const t = useT();
  const { formAction, pending, formError } = useAuthForm(keepOnFailure(t, setTopicActive, "syl.err.lost"), emptySchema);
  return (
    <form action={formAction}>
      <input type="hidden" name="topic_id" value={topic.id} />
      <input type="hidden" name="active" value={topic.is_active ? "false" : "true"} />
      <Button type="submit" variant="outline" disabled={pending} className="min-h-11">
        {topic.is_active ? t("syl.switchOff") : t("syl.switchOn")}
      </Button>
      <FormAlert message={formError} />
    </form>
  );
}

/** One step up/down in teaching order; posts the full reordered id list. */
export function MoveTopicForm({
  classId,
  subjectId,
  topic,
  direction,
  topicIds,
}: {
  classId: string;
  subjectId: string;
  topic: SyllabusTopic;
  direction: "up" | "down";
  topicIds: string[] | null;
}) {
  const t = useT();
  const { formAction, pending, formError } = useAuthForm(keepOnFailure(t, reorderTopics, "syl.err.lost"), emptySchema);
  const label = t(direction === "up" ? "syl.moveUp" : "syl.moveDown", { title: topic.title });
  return (
    <form action={formAction} className="flex flex-col">
      <input type="hidden" name="class_id" value={classId} />
      <input type="hidden" name="subject_id" value={subjectId} />
      <input type="hidden" name="topic_ids" value={JSON.stringify(topicIds ?? [])} />
      <Button
        type="submit"
        variant="outline"
        disabled={pending || topicIds === null}
        aria-label={label}
        title={label}
        className="min-h-11 min-w-11 px-3"
      >
        <span aria-hidden="true">{direction === "up" ? "↑" : "↓"}</span>
      </Button>
      <FormAlert message={formError} />
    </form>
  );
}

/** Mark one topic covered for the chosen section (date + optional note). */
export function MarkCoveredForm({
  topic,
  sectionId,
  today,
}: {
  topic: SyllabusTopic;
  sectionId: string;
  today: string;
}) {
  const t = useT();
  const schema = useMemo(() => markCoveredSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(
    keepOnFailure(t, markCovered, "syl.err.lost"),
    schema,
  );
  const id = `syl-mark-${topic.id}`;
  return (
    <form action={formAction} onSubmit={onSubmit} noValidate className="flex flex-col gap-3">
      <input type="hidden" name="topic_id" value={topic.id} />
      <input type="hidden" name="section_id" value={sectionId} />
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField id={`${id}-date`} label={t("syl.coveredDate")} error={errors.covered_on}>
          <input
            name="covered_on"
            type="date"
            max={today}
            defaultValue={topic.covered_on ?? today}
            className={fieldClass}
            {...fieldAria(`${id}-date`, errors.covered_on)}
          />
        </FormField>
        <FormField id={`${id}-note`} label={t("syl.coverageNote")} error={errors.note}>
          <input
            name="note"
            dir="auto"
            defaultValue={topic.coverage_note ?? ""}
            className={fieldClass}
            {...fieldAria(`${id}-note`, errors.note)}
          />
        </FormField>
      </div>
      <FormAlert message={formError} />
      {state.done ? (
        <p role="status" className="text-sm font-medium text-primary">
          {t("syl.saved")}
        </p>
      ) : null}
      <Button type="submit" disabled={pending} className="min-h-11 self-start px-6">
        {pending ? t("syl.saving") : t("syl.markCovered")}
      </Button>
    </form>
  );
}

/** Undo the covered mark for the chosen section. */
export function UnmarkCoveredForm({ topic, sectionId }: { topic: SyllabusTopic; sectionId: string }) {
  const t = useT();
  const { formAction, pending, formError } = useAuthForm(keepOnFailure(t, unmarkCovered, "syl.err.lost"), emptySchema);
  return (
    <form action={formAction}>
      <input type="hidden" name="topic_id" value={topic.id} />
      <input type="hidden" name="section_id" value={sectionId} />
      <Button type="submit" variant="outline" disabled={pending} className="min-h-11">
        {t("syl.unmark")}
      </Button>
      <FormAlert message={formError} />
    </form>
  );
}
