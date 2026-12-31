import { LiveCountdown, LiveJoin, LiveStatusPill, LiveWhen } from "@/components/lms/live-bits";
import { LiveCancel, LiveClassForm, type LiveOption, type LiveSlot } from "@/components/lms/live-forms";
import { PageHeader } from "@/components/school/bits";
import { LoadProblem, NoAccess } from "@/components/school/server-bits";
import { StaffAlerts } from "@/components/staff/api-alerts";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { requireUser } from "@/lib/auth/api";
import { teacherSlots } from "@/lib/diary/rules";
import type { Locale, Translate } from "@/lib/i18n";
import { getServerLocale, getServerT } from "@/lib/i18n-server";
import {
  canEditLiveClass,
  canSeeLiveAttendance,
  liveStatusParam,
  showLiveReminder,
  uuidParam,
  type LiveAttendance,
  type LiveClass,
} from "@/lib/lms/live-rules";
import { formatDateTime } from "@/lib/format";
import { canOpenLessons, canWriteLessons, isTeacherScoped } from "@/lib/lms/rules";
import { scall, signal } from "@/lib/school/api";
import { loadSyllabusPickers } from "@/lib/syllabus/pickers";

const shell = "mx-auto flex w-full max-w-5xl flex-col gap-5 [overflow-wrap:anywhere]";
const get = () => ({ cache: "no-store" as const, signal: signal() });

export type LiveClassesQuery = {
  sectionId?: string;
  subjectId?: string;
  status?: string;
  attendanceId?: string;
};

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
  const t = await getServerT();
  const locale = await getServerLocale();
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

  // Who tapped Join, for one session at a time (?attendance=<id>).
  // Only fetched when this login may see names; the API 404s others.
  const attendanceId = uuidParam(query.attendanceId);
  const attendanceSession = attendanceId
    ? sessions.data.find((session) => session.id === attendanceId)
    : undefined;
  const attendance =
    attendanceSession && canSeeLiveAttendance(me.permissions, attendanceSession)
      ? await scall((c) =>
          c.GET("/api/v1/lms/live-classes/{session_id}/attendance", {
            ...get(),
            params: { path: { session_id: attendanceSession.id } },
          }),
        )
      : null;

  const canAdd =
    write && (teacherScoped ? (slots?.length ?? 0) > 0 : sectionOptions.length > 0 && teacherOptions.length > 0);
  return (
    <div className={shell}>
      {header}
      {/* The reminder is only useful if this phone can ring: the turn-on card sits
          where the teacher reads about the class, not buried in settings. */}
      {base === "/teacher/live-classes" ? <StaffAlerts from={base} userId={me.id} intro="al.staff.introLive" /> : null}
      {!write ? (
        <p role="status" className="rounded-xl border border-s-4 border-s-primary bg-card p-4 text-sm shadow-sm">
          {t("live.viewOnly")}
        </p>
      ) : null}
      {filterForm}
      <Card>
        <CardTitle>
          {sessions.data.length === 1
            ? t("live.countOne")
            : t("live.count", { count: String(sessions.data.length) })}
        </CardTitle>
        <div className="mt-4 flex flex-col gap-3">
          {sessions.data.length === 0 ? (
            <p role="status" className="text-sm text-muted-foreground">
              {t("live.none")}
            </p>
          ) : (
            <ol className="flex flex-col gap-3">
              {sessions.data.map((session) => (
                <LiveRow
                  key={session.id}
                  t={t}
                  locale={locale}
                  session={session}
                  base={base}
                  editable={canEditLiveClass(me.permissions, session)}
                  canSeeAttendance={canSeeLiveAttendance(me.permissions, session)}
                  attendance={
                    attendanceSession?.id === session.id && attendance?.kind === "ok"
                      ? attendance.data
                      : null
                  }
                  attendanceOpen={attendanceSession?.id === session.id}
                />
              ))}
            </ol>
          )}
          {write && teacherScoped && (slots?.length ?? 0) === 0 ? (
            <p role="status" className="text-sm text-muted-foreground">
              {t("live.noSlots")}
            </p>
          ) : null}
          {canAdd ? (
            <details
              className="group rounded-xl border bg-background p-4"
              open={sessions.data.length === 0}
            >
              <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 text-sm font-semibold [&::-webkit-details-marker]:hidden">
                {t("live.add")}
                <Chevron />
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

/** Disclosure chevron for the Schedule/Edit <details> summaries. */
function Chevron() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180"
    >
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

function LiveRow({
  t,
  locale,
  session,
  base,
  editable,
  canSeeAttendance,
  attendance,
  attendanceOpen,
}: {
  t: Translate;
  locale: Locale;
  session: LiveClass;
  base: string;
  editable: boolean;
  canSeeAttendance: boolean;
  attendance: LiveAttendance | null;
  attendanceOpen: boolean;
}) {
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
            {session.series_id ? (
              <span className="rounded-full border px-2 py-0.5 font-semibold">
                {t("live.seriesChip", {
                  index: String(session.series_index ?? ""),
                  count: String(session.series_count),
                })}
              </span>
            ) : null}
            {showLiveReminder(session) && session.reminders_queued > 0 ? (
              <span
                className="rounded-full border border-primary/40 bg-primary/5 px-2 py-0.5 font-semibold text-primary"
                data-testid="live-reminder-chip"
              >
                {session.reminders_queued === 1
                  ? t("live.reminderChipOne")
                  : t("live.reminderChip", { count: String(session.reminders_queued) })}
              </span>
            ) : null}
            <span className="rounded-full border px-2 py-0.5 font-semibold">
              {session.audience === "selected"
                ? t("live.sentToSelected", { count: String(session.recipient_count) })
                : t("live.sentToSection")}
            </span>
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
      {canSeeAttendance ? (
        <div className="mt-3">
          <a
            href={attendanceOpen ? base : `${base}?attendance=${session.id}`}
            data-testid="live-attendance-toggle"
            className="inline-flex min-h-11 items-center rounded-xl border px-4 text-sm font-semibold shadow-sm transition hover:bg-muted"
          >
            {t("live.attendance")} ·{" "}
            {t("live.attendanceCount", {
              joined: String(session.joined_count),
              total: String(session.roster_count),
            })}
            {attendanceOpen ? ` · ${t("live.hideAttendance")}` : ""}
          </a>
          {attendanceOpen && attendance ? <AttendancePanel t={t} locale={locale} attendance={attendance} /> : null}
        </div>
      ) : null}
      {editable ? (
        <>
          <details className="group mt-4 rounded-xl border bg-card px-4 py-1">
            <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 text-sm font-semibold [&::-webkit-details-marker]:hidden">
              {t("live.edit")}
              <Chevron />
            </summary>
            <div className="pt-2 pb-4">
              <LiveClassForm session={session} />
            </div>
          </details>
          <div className="mt-4 border-t pt-4">
            <LiveCancel session={session} />
          </div>
        </>
      ) : null}
    </li>
  );
}


/** Joined / not-joined roster for one session (host + office only). */
function AttendancePanel({ t, locale, attendance }: { t: Translate; locale: Locale; attendance: LiveAttendance }) {
  return (
    <div className="mt-3 rounded-xl border bg-card p-4" data-testid="live-attendance">
      <p className="text-sm font-semibold">
        {t("live.attendanceCount", {
          joined: String(attendance.joined_count),
          total: String(attendance.roster_count),
        })}
      </p>
      <p className="mt-1 text-xs text-muted-foreground">{t("live.attendanceHint")}</p>
      {attendance.students.length === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">{t("live.attendanceNone")}</p>
      ) : (
        <ul className="mt-3 flex flex-col divide-y">
          {attendance.students.map((student) => (
            <li
              key={student.student_id}
              className="flex min-h-11 flex-col items-start justify-center gap-y-0.5 py-2 sm:flex-row sm:items-center sm:gap-x-3"
            >
              <span dir="auto" className="min-w-0 break-words text-sm font-medium sm:flex-1">
                {student.name}
                <span className="ms-2 text-xs font-normal text-muted-foreground">
                  {student.admission_no}
                </span>
              </span>
              {student.joined && student.first_joined_at ? (
                <span className="text-sm font-medium text-primary">
                  ✓ {t("live.joinedAt", { time: formatDateTime(student.first_joined_at, locale) })}
                  {student.join_count > 1
                    ? ` · ${t("live.joinTaps", { count: String(student.join_count) })}`
                    : ""}
                </span>
              ) : (
                <span className="text-sm text-muted-foreground">{t("live.notJoined")}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
