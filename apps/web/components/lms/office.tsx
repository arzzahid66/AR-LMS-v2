import { LessonBody, LessonLinks, LessonStatusPill, PublishedLine } from "@/components/lms/bits";
import { LessonForm, LessonTransitions } from "@/components/lms/forms";
import { PageHeader } from "@/components/school/bits";
import { LoadProblem, NoAccess } from "@/components/school/server-bits";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { requireUser } from "@/lib/auth/api";
import { teacherSlots } from "@/lib/diary/rules";
import { getServerT } from "@/lib/i18n-server";
import {
  canEditLesson,
  canOpenLessons,
  canWriteLessons,
  isTeacherScoped,
  statusParam,
  uuidParam,
  type Lesson,
} from "@/lib/lms/rules";
import { scall, signal } from "@/lib/school/api";
import { loadSyllabusPickers } from "@/lib/syllabus/pickers";
import { scopePickers, type SyllabusPickers } from "@/lib/syllabus/rules";

const shell = "flex w-full flex-col gap-5 [overflow-wrap:anywhere]";
const get = () => ({ cache: "no-store" as const, signal: signal() });

export type LessonsQuery = {
  classId?: string;
  subjectId?: string;
  status?: string;
  mine?: string;
  q?: string;
};

/**
 * Office/teacher lessons (`base` = the area this login came from): filter by
 * class + subject + status (or all), search titles, add a draft for the
 * picked class + subject, edit/publish/unpublish/archive. Writes follow
 * lms.write (own assignments, own lessons) or lms.manage (office); a
 * teacher-scoped login only ever picks from its own slots, and the API
 * re-checks every scope (404 = not yours, shown plainly).
 */
export async function LessonsPage({
  base,
  query,
}: {
  base: "/admin/lessons" | "/teacher/lessons";
  query: LessonsQuery;
}) {
  const t = await getServerT();
  const me = await requireUser(base);
  if (!canOpenLessons(me.permissions)) return <NoAccess />;
  const write = canWriteLessons(me.permissions);
  const teacherScoped = isTeacherScoped(me.permissions);
  const header = <PageHeader title={t("lms.title")} description={t("lms.desc")} />;

  const [allPickers, mine] = await Promise.all([
    loadSyllabusPickers(me),
    teacherScoped ? scall((c) => c.GET("/api/v1/students/teaching-assignments/me", get())) : null,
  ]);

  let pickers: SyllabusPickers = allPickers;
  if (teacherScoped) {
    if (mine?.kind === "forbidden") {
      return (
        <div className={shell}>
          {header}
          <Card role="alert">
            <CardDescription>{t("lms.notLinked")}</CardDescription>
          </Card>
        </div>
      );
    }
    if (mine?.kind !== "ok") {
      return (
        <div className={shell}>
          {header}
          {mine ? <LoadProblem result={mine} /> : null}
        </div>
      );
    }
    const slots = teacherSlots(
      mine.data.class_teacher_of,
      mine.data.teaching,
      allPickers.classes.map((c) => ({ id: c.id, subject_ids: c.subjectIds })),
      allPickers.subjects,
    );
    pickers = scopePickers(allPickers, slots);
    if (pickers.classes.length === 0) {
      return (
        <div className={shell}>
          {header}
          <Card>
            <CardDescription>{t("lms.noSections")}</CardDescription>
          </Card>
        </div>
      );
    }
  }

  // "all" (or an unknown id) = no filter; no class asked = first pickable
  // class + its first taught subject, so the add form has a clear target.
  const askedClass = query.classId === "all" ? "all" : uuidParam(query.classId);
  const cls =
    askedClass === "all" ? undefined : (pickers.classes.find((c) => c.id === askedClass) ?? pickers.classes[0]);
  const subjectsOfClass = cls ? pickers.subjects.filter((subject) => cls.subjectIds.includes(subject.id)) : pickers.subjects;
  const askedSubject = query.subjectId === "all" ? "all" : uuidParam(query.subjectId);
  const subjectId =
    askedSubject === "all"
      ? undefined
      : subjectsOfClass.some((s) => s.id === askedSubject)
        ? askedSubject
        : cls
          ? subjectsOfClass[0]?.id
          : undefined;
  const status = statusParam(query.status);
  const onlyMine = query.mine === "1";
  const search = (query.q ?? "").trim().slice(0, 100) || undefined;

  const pickerForm = (
    <Card>
      <form method="get" action={base} aria-label={t("lms.title")} className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <label htmlFor="lms-class" className="text-sm font-medium">
            {t("lms.class")}
          </label>
          <select id="lms-class" name="class" defaultValue={cls?.id ?? "all"} className={fieldClass}>
            <option value="all">{t("lms.allClasses")}</option>
            {pickers.classes.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="lms-subject" className="text-sm font-medium">
            {t("lms.subject")}
          </label>
          <select id="lms-subject" name="subject" defaultValue={subjectId ?? "all"} className={fieldClass}>
            <option value="all">{t("lms.allSubjects")}</option>
            {subjectsOfClass.map((subject) => (
              <option key={subject.id} value={subject.id}>
                {subject.name}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="lms-status" className="text-sm font-medium">
            {t("lms.status")}
          </label>
          <select id="lms-status" name="status" defaultValue={status ?? "all"} className={fieldClass}>
            <option value="all">{t("lms.status.all")}</option>
            <option value="draft">{t("lms.status.draft")}</option>
            <option value="published">{t("lms.status.published")}</option>
            <option value="archived">{t("lms.status.archived")}</option>
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="lms-q" className="text-sm font-medium">
            {t("lms.search")}
          </label>
          <input id="lms-q" name="q" dir="auto" defaultValue={search ?? ""} className={fieldClass} />
        </div>
        <label className="flex min-h-11 items-center gap-2 text-sm font-medium">
          <input type="checkbox" name="mine" value="1" defaultChecked={onlyMine} className="size-5" />
          {t("lms.mine")}
        </label>
        <div className="flex items-center">
          <Button type="submit" variant="outline" className="min-h-11 px-6">
            {t("lms.show")}
          </Button>
        </div>
      </form>
    </Card>
  );

  if (pickers.classes.length === 0) {
    return (
      <div className={shell}>
        {header}
        <Card>
          <CardDescription>{t("lms.noPickers")}</CardDescription>
        </Card>
      </div>
    );
  }

  const lessons = await scall((c) =>
    c.GET("/api/v1/lms/lessons", {
      ...get(),
      params: {
        query: {
          class_id: cls?.id,
          subject_id: subjectId,
          status,
          mine: onlyMine,
          search,
        },
      },
    }),
  );

  if (lessons.kind !== "ok") {
    return (
      <div className={shell}>
        {header}
        {pickerForm}
        <LoadProblem result={lessons} />
      </div>
    );
  }

  const canAdd = write && cls !== undefined && subjectId !== undefined;
  return (
    <div className={shell}>
      {header}
      {!write ? (
        <p role="status" className="rounded-xl border border-s-4 border-s-primary bg-card p-4 text-sm shadow-sm">
          {t("lms.viewOnly")}
        </p>
      ) : null}
      {pickerForm}
      {cls && subjectsOfClass.length === 0 ? (
        <Card>
          <CardDescription>{t("lms.noSubjects")}</CardDescription>
        </Card>
      ) : null}

      <Card>
        <CardTitle>{t("lms.count", { count: String(lessons.data.length) })}</CardTitle>
        <div className="mt-4 flex flex-col gap-3">
          {lessons.data.length === 0 ? (
            <p role="status" className="text-sm text-muted-foreground">
              {t("lms.none")}
            </p>
          ) : (
            <ol className="flex flex-col gap-3">
              {lessons.data.map((lesson) => (
                <LessonRow key={lesson.id} lesson={lesson} editable={canEditLesson(me.permissions, lesson, me.id)} />
              ))}
            </ol>
          )}
          {write && !canAdd && subjectsOfClass.length > 0 ? (
            <p role="status" className="text-sm text-muted-foreground">
              {t("lms.pickTargetHint")}
            </p>
          ) : null}
          {canAdd ? (
            <details className="rounded-xl border bg-background p-4" open={lessons.data.length === 0}>
              <summary className="flex min-h-11 cursor-pointer items-center text-sm font-semibold">
                {t("lms.addLesson")}
              </summary>
              <div className="mt-2 flex flex-col gap-4">
                <p className="text-sm text-muted-foreground">{t("lms.addHint")}</p>
                <LessonForm classId={cls.id} subjectId={subjectId} />
              </div>
            </details>
          ) : null}
        </div>
      </Card>
    </div>
  );
}

async function LessonRow({ lesson, editable }: { lesson: Lesson; editable: boolean }) {
  const t = await getServerT();
  return (
    <li className="rounded-xl border bg-background p-4" data-testid="lms-lesson">
      <div className="flex flex-wrap items-start gap-2">
        <div className="min-w-0 flex-1">
          <LessonBody lesson={lesson} />
        </div>
        <LessonStatusPill status={lesson.status} />
      </div>
      <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
        <span>
          {lesson.class_name} · {lesson.subject_name}
        </span>
        {lesson.author_name ? <span>{t("lms.byAuthor", { name: lesson.author_name })}</span> : null}
      </p>
      <PublishedLine lesson={lesson} />
      <LessonLinks lesson={lesson} />
      {lesson.status === "archived" ? (
        <p className="mt-3 text-sm text-muted-foreground">{t("lms.archivedNote")}</p>
      ) : editable ? (
        <>
          <div className="mt-4 border-t pt-4">
            <LessonTransitions lesson={lesson} />
          </div>
          <details className="mt-3 rounded-xl border bg-card px-4 py-1">
            <summary className="flex min-h-11 cursor-pointer items-center text-sm font-semibold">
              {t("lms.editLesson")}
            </summary>
            <div className="pt-2 pb-4">
              <LessonForm classId={lesson.class_id} subjectId={lesson.subject_id} lesson={lesson} />
            </div>
          </details>
        </>
      ) : null}
    </li>
  );
}
