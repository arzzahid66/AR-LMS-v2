import { LiveCountdown, LiveJoin, LiveStatusPill, LiveWhen } from "@/components/lms/live-bits";
import { LiveCancel, LiveClassForm, type LiveOption, type LiveSlot } from "@/components/lms/live-forms";
import { LoadProblem, NoAccess, PageHeader } from "@/components/school/bits";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { requireUser } from "@/lib/auth/api";
import { teacherSlots } from "@/lib/diary/rules";
import { getT } from "@/lib/i18n";
import { canEditLiveClass, liveStatusParam, uuidParam, type LiveClass } from "@/lib/lms/live-rules";
import { canOpenLessons, canWriteLessons, isTeacherScoped } from "@/lib/lms/rules";
import { scall, signal } from "@/lib/school/api";
import { loadSyllabusPickers } from "@/lib/syllabus/pickers";

const shell = "flex w-full flex-col gap-5 [overflow-wrap:anywhere]";
const get = () => ({ cache: "no-store" as const, signal: signal() });

export type LiveClassesQuery = { sectionId?: string; subjectId?: string; status?: string };

/**
 * Office/teacher live classes (`base` = the area this login came
 * from): filter by section + subject + status, schedule a class
 * (teacher: own assigned slots; office: any section/subject/teacher
 * in scope), edit/cancel, open the meeting link. A teacher sees only
 * their own sessions; view-only staff see the list without links.
 * The API re-checks every scope (404 = not yours, shown plainly).
 */
export async function LiveClassesPage({
  base,
  query,
}: {
  base: "/admin/live-classes" | "/teacher/live-classes";
  query: LiveClassesQuery;
}) {
  const t = getT();
  const me = await requireUser(base);
  if (!canOpenLessons(me.permissions)) return <NoAccess />;
  const write = canWriteLessons(me.permissions);
  const teacherScoped = isTeacherScoped(me.permissions);
  const header = <PageHeader title={t("live.title")} description={t("live.desc")} />;

  const [pickers, mine, staff] = await Promise.all([
    loadSyllabusPickers(me),
    teacherScoped ? scall((c) => c.GET("/api/v1/students/teaching-assignments/me", get())) : null,
    !teacherScoped && write
      ? scall((c) =>
          c.GET("/api/v1/students/staff", {
            ...get(),
            params: { query: { status: "active", page_size: 200 } },
          }),
        )
      : null,
  ]);

  let slots: LiveSlot[] | undefined;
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
    slots = teacherSlots(
      mine.data.class_teacher_of,
      mine.data.teaching,
      pickers.classes.map((c) => ({ id: c.id, subject_ids: c.subjectIds })),
      pickers.subjects,
    ).map((slot) => ({
      sectionId: slot.sectionId,
      subjectId: slot.subjectId,
      label: `${slot.className} — ${slot.sectionName} · ${slot.subjectName}`,
    }));
  }

  const sectionOptions: LiveOption[] = pickers.classes.flatMap((c) =>
    c.sections.map((s) => ({ id: s.id, label: `${c.name} — ${s.name}` })),
  );
  const subjectOptions: LiveOption[] = pickers.subjects.map((s) => ({ id: s.id, label: s.name }));
  const teacherOptions: LiveOption[] =
    staff?.kind === "ok" ? staff.data.items.map((s) => ({ id: s.id, label: s.name })) : [];

  const sectionId = query.sectionId === "all" ? undefined : uuidParam(query.sectionId);
  const subjectId = query.subjectId === "all" ? undefined : uuidParam(query.subjectId);
  const status = liveStatusParam(query.status);

  const sessions = await scall((c) =>
    c.GET("/api/v1/lms/live-classes", {
      ...get(),
      params: { query: { section_id: sectionId, subject_id: subjectId, status } },
    }),
  );

  const filterForm = (
    <Card>
      <form method="get" action={base} aria-label={t("live.title")} className="grid gap-3 sm:grid-cols-3">
        <div className="flex flex-col gap-1">
          <label htmlFor="live-section" className="text-sm font-medium">
            {t("live.section")}
          </label>
          <select id="live-section" name="section" defaultValue={sectionId ?? "all"} className={fieldClass}>
            <option value="all">{t("live.allSections")}</option>
            {sectionOptions.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="live-subject" className="text-sm font-medium">
            {t("live.subject")}
          </label>
          <select id="live-subject" name="subject" defaultValue={subjectId ?? "all"} className={fieldClass}>
            <option value="all">{t("live.allSubjects")}</option>
            {subjectOptions.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="live-status" className="text-sm font-medium">
            {t("live.status")}
          </label>
          <select id="live-status" name="status" defaultValue={status ?? "all"} className={fieldClass}>
            <option value="all">{t("live.status.all")}</option>
            <option value="scheduled">{t("live.status.scheduled")}</option>
            <option value="live">{t("live.status.live")}</option>
            <option value="completed">{t("live.status.completed")}</option>
            <option value="cancelled">{t("live.status.cancelled")}</option>
          </select>
        </div>
        <div className="flex items-center">
          <Button type="submit" variant="outline" className="min-h-11 px-6">
            {t("live.show")}
          </Button>
        </div>
      </form>
    </Card>
  );

  if (sessions.kind !== "ok") {
    return (
      <div className={shell}>
        {header}
        {filterForm}
        <LoadProblem result={sessions} />
      </div>
    );
  }

  const canAdd =
    write && (teacherScoped ? (slots?.length ?? 0) > 0 : sectionOptions.length > 0 && teacherOptions.length > 0);
  return (
    <div className={shell}>
      {header}
      {!write ? (
        <p role="status" className="rounded-xl border border-s-4 border-s-primary bg-card p-4 text-sm shadow-sm">
          {t("live.viewOnly")}
        </p>
      ) : null}
      {filterForm}
      <Card>
        <CardTitle>{t("live.count", { count: String(sessions.data.length) })}</CardTitle>
        <div className="mt-4 flex flex-col gap-3">
          {sessions.data.length === 0 ? (
            <p role="status" className="text-sm text-muted-foreground">
              {t("live.none")}
            </p>
          ) : (
            <ol className="flex flex-col gap-3">
              {sessions.data.map((session) => (
                <LiveRow key={session.id} session={session} editable={canEditLiveClass(me.permissions, session)} />
              ))}
            </ol>
          )}
          {write && teacherScoped && (slots?.length ?? 0) === 0 ? (
            <p role="status" className="text-sm text-muted-foreground">
              {t("live.noSlots")}
            </p>
          ) : null}
          {canAdd ? (
            <details className="rounded-xl border bg-background p-4" open={sessions.data.length === 0}>
              <summary className="flex min-h-11 cursor-pointer items-center text-sm font-semibold">
                {t("live.add")}
              </summary>
              <div className="mt-2 flex flex-col gap-4">
                <p className="text-sm text-muted-foreground">{t("live.addHint")}</p>
                {teacherScoped ? (
                  <LiveClassForm slots={slots} />
                ) : (
                  <LiveClassForm sections={sectionOptions} subjects={subjectOptions} teachers={teacherOptions} />
                )}
              </div>
            </details>
          ) : null}
        </div>
      </Card>
    </div>
  );
}

function LiveRow({ session, editable }: { session: LiveClass; editable: boolean }) {
  const t = getT();
  return (
    <li className="rounded-xl border bg-background p-4" data-testid="live-class">
      <div className="flex flex-wrap items-start gap-2">
        <div className="min-w-0 flex-1">
          <p dir="auto" className="break-words text-base font-semibold">
            {session.title}
          </p>
          <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <span>
              {session.class_name} — {session.section_name} · {session.subject_name}
            </span>
            <span>{t("live.byTeacher", { name: session.teacher_name })}</span>
          </p>
          <LiveWhen session={session} />
          <LiveCountdown session={session} />
          {session.notes ? (
            <p dir="auto" className="mt-1 text-sm text-muted-foreground">
              {session.notes}
            </p>
          ) : null}
        </div>
        <LiveStatusPill session={session} />
      </div>
      <LiveJoin session={session} />
      {editable ? (
        <>
          <div className="mt-4 border-t pt-4">
            <LiveCancel session={session} />
          </div>
          <details className="mt-3 rounded-xl border bg-card px-4 py-1">
            <summary className="flex min-h-11 cursor-pointer items-center text-sm font-semibold">
              {t("live.edit")}
            </summary>
            <div className="pt-2 pb-4">
              <LiveClassForm session={session} />
            </div>
          </details>
        </>
      ) : null}
    </li>
  );
}
