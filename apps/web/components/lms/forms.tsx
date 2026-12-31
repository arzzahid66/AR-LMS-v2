"use client";

import { useT } from "@/components/locale-provider";
import { useMemo } from "react";
import { FormAlert, useAuthForm } from "@/components/auth/form-bits";
import { ActionButton } from "@/components/school/action-button";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { FormField, fieldAria } from "@/components/ui/form-field";
import { keepOnFailure } from "@/lib/fee-desk/offline";
import { saveLesson, transitionLesson } from "@/lib/lms/actions";
import { lessonSchema, type Lesson } from "@/lib/lms/rules";
import { cn } from "@/lib/utils";

/**
 * Add a lesson to the chosen class + subject, or edit the one passed in.
 * Titles/descriptions in English and/or Urdu; video and/or PDF https links.
 * A new lesson is a draft until it is published from the list.
 */
export function LessonForm({
  classId,
  subjectId,
  lesson,
}: {
  classId: string;
  subjectId: string;
  lesson?: Lesson;
}) {
  const t = useT();
  const schema = useMemo(() => lessonSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(
    keepOnFailure(t, saveLesson, "lms.err.lost"),
    schema,
  );
  const id = lesson ? `lms-lesson-${lesson.id}` : "lms-lesson-new";
  return (
    <form action={formAction} onSubmit={onSubmit} noValidate className="flex flex-col gap-3">
      <input type="hidden" name="lesson_id" value={lesson?.id ?? ""} />
      <input type="hidden" name="class_id" value={classId} />
      <input type="hidden" name="subject_id" value={subjectId} />
      <input type="hidden" name="sort_order" value={lesson?.sort_order ?? ""} />
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField id={`${id}-title-en`} label={t("lms.titleEn")} hint={t("lms.titleHint")} error={errors.title_en}>
          <input
            name="title_en"
            dir="auto"
            defaultValue={lesson?.title_en ?? ""}
            className={fieldClass}
            {...fieldAria(`${id}-title-en`, errors.title_en)}
          />
        </FormField>
        <FormField id={`${id}-title-ur`} label={t("lms.titleUr")} error={errors.title_ur}>
          <input
            name="title_ur"
            dir="rtl"
            lang="ur"
            defaultValue={lesson?.title_ur ?? ""}
            className={fieldClass}
            {...fieldAria(`${id}-title-ur`, errors.title_ur)}
          />
        </FormField>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField id={`${id}-desc-en`} label={t("lms.descriptionEn")} error={errors.description_en}>
          <textarea
            name="description_en"
            dir="auto"
            rows={2}
            defaultValue={lesson?.description_en ?? ""}
            className={cn(fieldClass, "h-auto py-2 leading-relaxed")}
            {...fieldAria(`${id}-desc-en`, errors.description_en)}
          />
        </FormField>
        <FormField id={`${id}-desc-ur`} label={t("lms.descriptionUr")} error={errors.description_ur}>
          <textarea
            name="description_ur"
            dir="rtl"
            lang="ur"
            rows={2}
            defaultValue={lesson?.description_ur ?? ""}
            className={cn(fieldClass, "h-auto py-2 leading-relaxed")}
            {...fieldAria(`${id}-desc-ur`, errors.description_ur)}
          />
        </FormField>
      </div>
      <FormField id={`${id}-video`} label={t("lms.videoUrl")} hint={t("lms.linkHint")} error={errors.video_url}>
        <input
          name="video_url"
          type="url"
          inputMode="url"
          dir="ltr"
          placeholder="https://www.youtube.com/watch?v=…"
          defaultValue={lesson?.video_url ?? ""}
          className={fieldClass}
          {...fieldAria(`${id}-video`, errors.video_url)}
        />
      </FormField>
      <FormField id={`${id}-pdf`} label={t("lms.pdfUrl")} error={errors.pdf_url}>
        <input
          name="pdf_url"
          type="url"
          inputMode="url"
          dir="ltr"
          placeholder="https://drive.google.com/…"
          defaultValue={lesson?.pdf_url ?? ""}
          className={fieldClass}
          {...fieldAria(`${id}-pdf`, errors.pdf_url)}
        />
      </FormField>
      <FormAlert message={formError} />
      {state.done ? (
        <p role="status" className="text-sm font-medium text-primary">
          {t("lms.saved")}
        </p>
      ) : null}
      <Button type="submit" disabled={pending} className="min-h-11 self-start px-6">
        {pending ? t("lms.saving") : t("lms.saveLesson")}
      </Button>
    </form>
  );
}

/**
 * Publish / unpublish / archive for one lesson, each behind the two-tap
 * confirm (publish reaches parents; archive is final). Only the moves the
 * lesson's state allows are offered; the API guards them again.
 */
export function LessonTransitions({ lesson }: { lesson: Lesson }) {
  const t = useT();
  if (lesson.status === "archived") {
    return <p className="text-sm text-muted-foreground">{t("lms.archivedNote")}</p>;
  }
  const moves =
    lesson.status === "draft"
      ? [
          { move: "publish", label: t("lms.publish"), hint: t("lms.publishHint"), variant: "default" as const },
          { move: "archive", label: t("lms.archive"), hint: t("lms.archiveHint"), variant: "outline" as const },
        ]
      : [
          { move: "unpublish", label: t("lms.unpublish"), hint: t("lms.unpublishHint"), variant: "outline" as const },
          { move: "archive", label: t("lms.archive"), hint: t("lms.archiveHint"), variant: "outline" as const },
        ];
  return (
    <div className="flex flex-col gap-3">
      {moves.map((entry) => (
        <div key={entry.move} className="flex flex-col gap-1">
          <div className="flex">
            <ActionButton
              action={transitionLesson}
              fields={{ lesson_id: lesson.id, move: entry.move }}
              label={entry.label}
              variant={entry.variant}
              confirm
              lostMessage="lms.err.lost"
            />
          </div>
          <p className="text-xs text-muted-foreground">{entry.hint}</p>
        </div>
      ))}
    </div>
  );
}
