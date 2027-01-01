"use client";

import { useT } from "@/components/locale-provider";
import { useEffect, useMemo, useRef, useState } from "react";
import { FormAlert, useAuthForm } from "@/components/auth/form-bits";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { FormField, fieldAria } from "@/components/ui/form-field";
import { charCount } from "@/lib/announcements/rules";
import { saveDiaryEntry } from "@/lib/diary/actions";
import type { DiarySectionChoice, DiarySubjectChoice } from "@/lib/diary/pickers";
import {
  HOMEWORK_MAX,
  NOTE_MAX,
  diarySchema,
  loadedDiaryEntry,
  parseSavedDiary,
  type DiaryEntry,
  type DiaryExpected,
} from "@/lib/diary/rules";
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
 *
 * `expected` is state, not derived from `initial`: after this form's own
 * successful save it adopts the stored entry the action hands back, so a
 * typo fix re-saves without a reload (the picker used to refuse its own
 * create with "someone else changed…"). The success revalidate refreshes
 * `initial` underneath, but that must never clobber the adopted value — and
 * after a refusal there is no revalidate, so a stale form keeps refusing.
 */
export function DiaryEntryForm({ idPrefix, today, sectionId, subjectId, entryDate, initial, pickers }: Props) {
  const t = useT();
  const schema = useMemo(() => diarySchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(saveDiaryEntry, schema);
  const [homework, setHomework] = useState(initial?.homework ?? "");
  const [note, setNote] = useState(initial?.note ?? "");
  const [date, setDate] = useState(entryDate ?? initial?.entry_date ?? today);
  const [section, setSection] = useState(sectionId ?? initial?.section_id ?? "");
  const [subject, setSubject] = useState(subjectId ?? initial?.subject_id ?? "");
  const [due, setDue] = useState(initial?.due_date ?? "");
  const [expected, setExpected] = useState<DiaryExpected | null>(() => loadedDiaryEntry(initial));
  const id = (name: string) => `${idPrefix}-${name}`;

  // Adopt the stored entry once per successful save, and only while the
  // form still points at the slot that was saved (the picker target may
  // have moved while the save was in flight). Never on error/lost: that
  // write may not have landed, so the retry must meet the guard as-is.
  // Render-phase adjustment (React's pattern for state derived from a
  // changed value), so the hidden field is right on the very next paint.
  const [adoptedFrom, setAdoptedFrom] = useState<object | null>(null);
  if (state.done && adoptedFrom !== state) {
    setAdoptedFrom(state);
    const saved = parseSavedDiary(state.data);
    if (saved && saved.sectionId === section && saved.subjectId === subject && saved.entryDate === date) {
      setExpected(saved.expected);
    }
  }

  // React resets the form element when a form action completes, which
  // clears the picker selects (and the due date) in the DOM while the
  // state above still holds the chosen values — the next Save would then
  // submit an empty section/subject. Re-apply the state values to the DOM
  // after every action result so what the user sees is what submits.
  const sectionRef = useRef<HTMLSelectElement>(null);
  const subjectRef = useRef<HTMLSelectElement>(null);
  const dateRef = useRef<HTMLInputElement>(null);
  const dueRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (sectionRef.current && sectionRef.current.value !== section) sectionRef.current.value = section;
    if (subjectRef.current && subjectRef.current.value !== subject) subjectRef.current.value = subject;
    if (dateRef.current && dateRef.current.value !== date) dateRef.current.value = date;
    if (dueRef.current && dueRef.current.value !== due) dueRef.current.value = due;
  }, [state, section, subject, date, due]);

  // A new picker target is a new slot: whatever was loaded/adopted belongs
  // to the old one, so the next save starts from "empty slot" again (an
  // entry already there then refuses with the exists wording).
  const pickSection = (value: string) => {
    setSection(value);
    setExpected(null);
  };
  const pickSubject = (value: string) => {
    setSubject(value);
    setExpected(null);
  };
  const pickDate = (value: string) => {
    setDate(value);
    setExpected(null);
  };

  return (
    <form action={formAction} onSubmit={onSubmit} noValidate className="flex flex-col gap-3">
      {/* The entry this form loaded or last saved (null = empty slot): the
          API answers 409 if it changed since, instead of silently putting
          the old text back. */}
      <input type="hidden" name="expected_entry" value={JSON.stringify(expected)} />
      {pickers ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <FormField id={id("section")} label={t("diary.section")} error={errors.section_id}>
            <select
              ref={sectionRef}
              name="section_id"
              value={section}
              onChange={(e) => pickSection(e.target.value)}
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
            <select
              ref={subjectRef}
              name="subject_id"
              value={subject}
              onChange={(e) => pickSubject(e.target.value)}
              className={fieldClass}
              {...fieldAria(id("subject"), errors.subject_id)}
            >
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
              ref={dateRef}
              name="entry_date"
              type="date"
              max={today}
              value={date}
              onChange={(e) => pickDate(e.target.value)}
              className={fieldClass}
              {...fieldAria(id("date"), errors.entry_date)}
            />
          </FormField>
        </div>
      ) : (
        <>
          <input type="hidden" name="section_id" value={section} />
          <input type="hidden" name="subject_id" value={subject} />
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
            ref={dueRef}
            name="due_date"
            type="date"
            min={date}
            value={due}
            onChange={(e) => setDue(e.target.value)}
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
        {pending ? t("sch.saving") : expected ? t("diary.saveChanges") : t("diary.save")}
      </Button>
    </form>
  );
}
