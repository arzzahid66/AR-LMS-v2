"use client";

import { useT } from "@/components/locale-provider";
import { useMemo, useState } from "react";
import { FormAlert, useAuthForm } from "@/components/auth/form-bits";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { FormField, fieldAria } from "@/components/ui/form-field";
import { charCount } from "@/lib/announcements/rules";
import { saveDiaryEntry } from "@/lib/diary/actions";
import type { DiarySectionChoice, DiarySubjectChoice } from "@/lib/diary/pickers";
import { HOMEWORK_MAX, NOTE_MAX, diarySchema, loadedDiaryEntry, type DiaryEntry } from "@/lib/diary/rules";
import { cn } from "@/lib/utils";

type Props = {
  /** Unique per form on the page, so field ids never clash between slots. */
  idPrefix: string;
  /** School today (`YYYY-MM-DD`): the entry date can never be after it. */
  today: string;
  /** Fixed target (teacher slot / office edit). Omit both for the office write form. */
  sectionId?: string;
  subjectId?: string;
  entryDate?: string;
  initial?: DiaryEntry;
  /** Office write form only: section/subject/date are chosen here. */
  pickers?: { sections: DiarySectionChoice[]; subjects: DiarySubjectChoice[] };
};

/**
 * Write or edit the one entry for a section + subject + day. Saving again edits
 * the same entry; there is no delete in v1. The loaded entry rides along as a
 * hidden field so a stale page cannot overwrite a colleague's correction.
 */
export function DiaryEntryForm({ idPrefix, today, sectionId, subjectId, entryDate, initial, pickers }: Props) {
  const t = useT();
  const schema = useMemo(() => diarySchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(saveDiaryEntry, schema);
  const [homework, setHomework] = useState(initial?.homework ?? "");
  const [note, setNote] = useState(initial?.note ?? "");
  const [date, setDate] = useState(entryDate ?? initial?.entry_date ?? today);
  const [section, setSection] = useState(sectionId ?? initial?.section_id ?? "");
  const id = (name: string) => `${idPrefix}-${name}`;

  return (
    <form action={formAction} onSubmit={onSubmit} noValidate className="flex flex-col gap-3">
      {/* The entry this page loaded (null = empty slot): the API answers 409
          if it changed since, instead of silently putting the old text back. */}
      <input type="hidden" name="expected_entry" value={JSON.stringify(loadedDiaryEntry(initial))} />
      {pickers ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <FormField id={id("section")} label={t("diary.section")} error={errors.section_id}>
            <select
              name="section_id"
              value={section}
              onChange={(e) => setSection(e.target.value)}
              className={fieldClass}
              {...fieldAria(id("section"), errors.section_id)}
            >
              <option value="">{t("diary.sectionPick")}</option>
              {pickers.sections.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.className} - {s.name}
                </option>
              ))}
            </select>
          </FormField>
          <FormField id={id("subject")} label={t("diary.subject")} error={errors.subject_id}>
            <select name="subject_id" defaultValue="" className={fieldClass} {...fieldAria(id("subject"), errors.subject_id)}>
              <option value="">{t("diary.subjectPick")}</option>
              {pickers.subjects.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </FormField>
          <FormField id={id("date")} label={t("diary.date")} error={errors.entry_date}>
            <input
              name="entry_date"
              type="date"
              max={today}
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className={fieldClass}
              {...fieldAria(id("date"), errors.entry_date)}
            />
          </FormField>
        </div>
      ) : (
        <>
          <input type="hidden" name="section_id" value={sectionId ?? initial?.section_id ?? ""} />
          <input type="hidden" name="subject_id" value={subjectId ?? initial?.subject_id ?? ""} />
          <input type="hidden" name="entry_date" value={date} />
        </>
      )}

      <FormField id={id("homework")} label={t("diary.homework")} hint={t("diary.homeworkHint")} error={errors.homework}>
        <textarea
          name="homework"
          dir="auto"
          rows={3}
          maxLength={HOMEWORK_MAX}
          value={homework}
          onChange={(e) => setHomework(e.target.value)}
          className={cn(fieldClass, "py-2 leading-relaxed")}
          {...fieldAria(id("homework"), errors.homework)}
        />
        <p className="text-end text-xs text-muted-foreground">
          {t("ann.form.chars", { count: String(charCount(homework.trim())), max: String(HOMEWORK_MAX) })}
        </p>
      </FormField>

      <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
        <FormField id={id("note")} label={t("diary.note")} error={errors.note}>
          <textarea
            name="note"
            dir="auto"
            rows={2}
            maxLength={NOTE_MAX}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className={cn(fieldClass, "py-2 leading-relaxed")}
            {...fieldAria(id("note"), errors.note)}
          />
        </FormField>
        <FormField id={id("due")} label={t("diary.dueDate")} error={errors.due_date}>
          <input
            name="due_date"
            type="date"
            min={date}
            defaultValue={initial?.due_date ?? ""}
            className={fieldClass}
            {...fieldAria(id("due"), errors.due_date)}
          />
        </FormField>
      </div>

      <FormAlert message={formError} />
      {state.done ? (
        <p role="status" className="rounded-md bg-success px-3 py-2 text-sm font-medium text-success-foreground">
          {t("sch.saved")}
        </p>
      ) : null}
      <Button type="submit" disabled={pending} className="self-start px-6">
        {pending ? t("sch.saving") : initial ? t("diary.saveChanges") : t("diary.save")}
      </Button>
    </form>
  );
}
