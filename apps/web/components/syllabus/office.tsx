import { CoveredLine, ProgressBar } from "@/components/syllabus/bits";
import {
  MarkCoveredForm,
  MoveTopicForm,
  TopicActiveForm,
  TopicForm,
  UnmarkCoveredForm,
} from "@/components/syllabus/forms";
import { PageHeader, Pill } from "@/components/school/bits";
import { LoadProblem, NoAccess } from "@/components/school/server-bits";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { requireUser } from "@/lib/auth/api";
import { teacherSlots } from "@/lib/diary/rules";
import { formatDate } from "@/lib/format";
import { getServerLocale, getServerT } from "@/lib/i18n-server";
import { scall, signal } from "@/lib/school/api";
import { loadSyllabusPickers } from "@/lib/syllabus/pickers";
import {
  canManageSyllabus,
  canViewSyllabus,
  canWriteSyllabus,
  groupByChapter,
  isTeacherScoped,
  movedTopicIds,
  pickSelection,
  schoolToday,
  scopePickers,
  uuidParam,
  type SyllabusPickers,
  type SyllabusTopic,
} from "@/lib/syllabus/rules";

const shell = "flex w-full flex-col gap-5 [overflow-wrap:anywhere]";
const get = () => ({ cache: "no-store" as const, signal: signal() });

export type SyllabusQuery = { classId?: string; subjectId?: string; sectionId?: string };

/**
 * Office/teacher syllabus (`base` = the area this login came from): pick a
 * class + subject (+ section), see topics grouped by chapter in teaching
 * order with per-section coverage progress. Writes follow syllabus.write
 * (own assignments) or syllabus.manage (office); a teacher-scoped login only
 * ever picks from its own slots, and the API re-checks every scope (404 =
 * not yours, shown plainly instead of a dead page).
 */
export async function SyllabusPage({ base, query }: { base: "/admin/syllabus" | "/teacher/syllabus"; query: SyllabusQuery }) {
  const t = await getServerT();
  const me = await requireUser(base);
  if (!canViewSyllabus(me.permissions) && !canManageSyllabus(me.permissions)) return <NoAccess />;
  const write = canWriteSyllabus(me.permissions);
  const teacherScoped = isTeacherScoped(me.permissions);
  const today = schoolToday();
  const header = <PageHeader title={t("syl.title")} description={t("syl.desc")} />;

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
            <CardDescription>{t("syl.notLinked")}</CardDescription>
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
            <CardDescription>{t("syl.noSections")}</CardDescription>
          </Card>
        </div>
      );
    }
  }

  const selection = pickSelection(pickers, {
    classId: uuidParam(query.classId),
    subjectId: uuidParam(query.subjectId),
    sectionId: query.sectionId === "none" ? "none" : uuidParam(query.sectionId),
  });
  const cls = pickers.classes.find((c) => c.id === selection.classId);
  const subjectsOfClass = cls
    ? pickers.subjects.filter((subject) => cls.subjectIds.includes(subject.id))
    : [];

  const pickerForm = (
    <Card>
      <form method="get" action={base} aria-label={t("syl.title")} className="grid gap-3 sm:grid-cols-3">
        <div className="flex flex-col gap-1">
          <label htmlFor="syl-class" className="text-sm font-medium">
            {t("syl.class")}
          </label>
          <select id="syl-class" name="class" defaultValue={selection.classId ?? ""} className={fieldClass}>
            {pickers.classes.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="syl-subject" className="text-sm font-medium">
            {t("syl.subject")}
          </label>
          <select id="syl-subject" name="subject" defaultValue={selection.subjectId ?? ""} className={fieldClass}>
            {subjectsOfClass.map((subject) => (
              <option key={subject.id} value={subject.id}>
                {subject.name}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="syl-section" className="text-sm font-medium">
            {t("syl.section")}
          </label>
          <select
            id="syl-section"
            name="section"
            defaultValue={selection.sectionId ?? "none"}
            className={fieldClass}
          >
            <option value="none">{t("syl.sectionPlanOnly")}</option>
            {(cls?.sections ?? []).map((section) => (
              <option key={section.id} value={section.id}>
                {section.name}
              </option>
            ))}
          </select>
        </div>
        <div className="sm:col-span-3">
          <Button type="submit" variant="outline" className="min-h-11 px-6">
            {t("syl.show")}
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
          <CardDescription>{t("syl.noPickers")}</CardDescription>
        </Card>
      </div>
    );
  }
  if (!selection.classId || !selection.subjectId) {
    return (
      <div className={shell}>
        {header}
        {pickerForm}
        <Card>
          <CardDescription>{t("syl.noSubjects")}</CardDescription>
        </Card>
      </div>
    );
  }

  const [topics, progress] = await Promise.all([
    scall((c) =>
      c.GET("/api/v1/syllabus/topics", {
        ...get(),
        params: {
          query: {
            class_id: selection.classId as string,
            subject_id: selection.subjectId as string,
            section_id: selection.sectionId,
            include_inactive: true,
          },
        },
      }),
    ),
    scall((c) =>
      c.GET("/api/v1/syllabus/progress", {
        ...get(),
        params: { query: { class_id: selection.classId as string, subject_id: selection.subjectId as string } },
      }),
    ),
  ]);

  if (topics.kind === "not_found" || progress.kind === "not_found") {
    return (
      <div className={shell}>
        {header}
        {pickerForm}
        <Card role="alert">
          <CardDescription>{t("syl.notYours")}</CardDescription>
        </Card>
      </div>
    );
  }
  if (topics.kind !== "ok" || progress.kind !== "ok") {
    return (
      <div className={shell}>
        {header}
        {pickerForm}
        {topics.kind !== "ok" ? <LoadProblem result={topics} /> : progress.kind !== "ok" ? <LoadProblem result={progress} /> : null}
      </div>
    );
  }

  const sectionName = cls?.sections.find((s) => s.id === selection.sectionId)?.name;
  return (
    <div className={shell}>
      {header}
      {!write ? (
        <p role="status" className="rounded-xl border border-s-4 border-s-primary bg-card p-4 text-sm shadow-sm">
          {t("syl.viewOnly")}
        </p>
      ) : null}
      {pickerForm}

      <Card>
        <CardTitle>{t("syl.progress")}</CardTitle>
        <CardDescription>{t("syl.progressDesc")}</CardDescription>
        <div className="mt-4 flex flex-col gap-3">
          {progress.data.sections.length === 0 ? (
            <p role="status" className="text-sm text-muted-foreground">
              {t("syl.none")}
            </p>
          ) : (
            progress.data.sections.map((section) => (
              <ProgressBar
                key={section.section_id}
                label={`${t("syl.section")} ${section.section_name}`}
                percent={section.percent}
                covered={section.covered_topics}
                total={progress.data.total_topics}
                highlight={section.section_id === selection.sectionId}
              />
            ))
          )}
        </div>
      </Card>

      <Card>
        <CardTitle>{t("syl.topics")}</CardTitle>
        <CardDescription>{t("syl.topicsDesc")}</CardDescription>
        {!selection.sectionId ? (
          <p role="status" className="mt-3 text-sm text-muted-foreground">
            {t("syl.pickSectionHint")}
          </p>
        ) : null}
        <div className="mt-4 flex flex-col gap-5">
          {topics.data.length === 0 ? (
            <p role="status" className="text-sm text-muted-foreground">
              {t("syl.none")}
            </p>
          ) : (
            groupByChapter(topics.data).map((group, groupIndex) => (
              <section key={`${group.chapter ?? ""}-${groupIndex}`} aria-label={group.chapter ?? t("syl.noChapter")}>
                <h2 className="mb-2 text-sm font-semibold tracking-wide text-muted-foreground uppercase">
                  {group.chapter ?? t("syl.noChapter")}
                </h2>
                <ol className="flex flex-col gap-3">
                  {group.topics.map((topic) => (
                    <TopicRow
                      key={topic.id}
                      topic={topic}
                      topics={topics.data}
                      classId={selection.classId as string}
                      subjectId={selection.subjectId as string}
                      sectionId={selection.sectionId}
                      sectionName={sectionName}
                      write={write}
                      today={today}
                    />
                  ))}
                </ol>
              </section>
            ))
          )}
          {write ? (
            <details className="rounded-xl border bg-background p-4" open={topics.data.length === 0}>
              <summary className="flex min-h-11 cursor-pointer items-center text-sm font-semibold">
                {t("syl.addTopic")}
              </summary>
              <div className="mt-4">
                <TopicForm classId={selection.classId} subjectId={selection.subjectId} />
              </div>
            </details>
          ) : null}
        </div>
      </Card>
    </div>
  );
}

async function TopicRow({
  topic,
  topics,
  classId,
  subjectId,
  sectionId,
  sectionName,
  write,
  today,
}: {
  topic: SyllabusTopic;
  topics: SyllabusTopic[];
  classId: string;
  subjectId: string;
  sectionId?: string;
  sectionName?: string;
  write: boolean;
  today: string;
}) {
  const t = await getServerT();
  const locale = await getServerLocale();
  return (
    <li className="rounded-xl border bg-background p-4" data-testid="syllabus-topic">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 break-words text-base font-semibold">{topic.title}</span>
            {topic.term ? <Pill>{topic.term}</Pill> : null}
            {!topic.is_active ? <Pill tone="warn">{t("syl.switchedOff")}</Pill> : null}
          </div>
          {topic.description ? (
            <p className="mt-1 text-sm whitespace-pre-wrap text-muted-foreground">{topic.description}</p>
          ) : null}
          {topic.target_date ? (
            <p className="mt-1 text-xs text-muted-foreground">
              {t("syl.targetBy", { date: formatDate(topic.target_date, locale) })}
            </p>
          ) : null}
          {sectionId && topic.is_active ? (
            <p className="mt-2">
              <CoveredLine coveredOn={topic.covered_on} coveredByName={topic.covered_by_name} note={topic.coverage_note} />
            </p>
          ) : null}
        </div>
        {write ? (
          <div className="flex shrink-0 flex-col gap-1.5">
            <MoveTopicForm
              classId={classId}
              subjectId={subjectId}
              topic={topic}
              direction="up"
              topicIds={movedTopicIds(topics, topic.id, "up")}
            />
            <MoveTopicForm
              classId={classId}
              subjectId={subjectId}
              topic={topic}
              direction="down"
              topicIds={movedTopicIds(topics, topic.id, "down")}
            />
          </div>
        ) : null}
      </div>

      {write && sectionId && topic.is_active ? (
        <div className="mt-3 flex flex-col items-stretch gap-2 sm:flex-row sm:items-start">
          <details className="min-w-0 flex-1 rounded-xl border bg-card px-4 py-1 sm:w-auto">
            <summary className="flex min-h-11 cursor-pointer items-center text-sm font-semibold">
              {topic.covered_on
                ? `${t("syl.changeCovered")}${sectionName ? ` · ${t("syl.section")} ${sectionName}` : ""}`
                : `${t("syl.markCovered")}${sectionName ? ` · ${t("syl.section")} ${sectionName}` : ""}`}
            </summary>
            <div className="pt-2 pb-4">
              <MarkCoveredForm topic={topic} sectionId={sectionId} today={today} />
            </div>
          </details>
          {topic.covered_on ? <UnmarkCoveredForm topic={topic} sectionId={sectionId} /> : null}
        </div>
      ) : null}

      {write ? (
        <details className="mt-3 rounded-xl border bg-card px-4 py-1">
          <summary className="flex min-h-11 cursor-pointer items-center text-sm font-semibold">
            {t("syl.editTopic")}
          </summary>
          <div className="flex flex-col gap-4 pt-2 pb-4">
            <TopicForm classId={classId} subjectId={subjectId} topic={topic} />
            <TopicActiveForm topic={topic} />
          </div>
        </details>
      ) : null}
    </li>
  );
}
