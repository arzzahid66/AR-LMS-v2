import { Suspense } from "react";
import { AttendanceProblem } from "@/components/roll-call/server-bits";
import { LeaveCount } from "@/components/roll-call/leave-count";
import { MyLeaveLink } from "@/components/staff-leave/links";
import { SectionCard } from "@/components/roll-call/section-card";
import { TaskTiles } from "@/components/task-tiles";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { requireUser } from "@/lib/auth/api";
import { chatEnabled } from "@/lib/chat/flags";
import { diaryEnabled } from "@/lib/diary/flags";
import { canWriteDiary } from "@/lib/diary/rules";
import { formatDate } from "@/lib/format";
import { teacherTasks } from "@/lib/home/tasks";
import { getServerLocale, getServerT } from "@/lib/i18n-server";
import { leaveEnabled } from "@/lib/leave/flags";
import { staffLeaveEnabled } from "@/lib/staff-leave/flags";
import { MyProfileLink } from "@/components/students/staff-profile-page";
import { MyClassesLink } from "@/components/students/my-classes-page";
import { staffProfileEnabled, teachingAssignmentsEnabled } from "@/lib/students/flags";
import { can } from "@/lib/school/permissions";
import { scall, signal } from "@/lib/school/api";
import { timetableEnabled } from "@/lib/timetable/flags";
import { getCurrentTenant } from "@/lib/tenant";

/** API mode: the signed-in teacher's sections today. The API decides which sections those are. */
export async function ApiTeacherDay({ attendanceOnly = false }: { attendanceOnly?: boolean } = {}) {
  const t = await getServerT();
  const locale = await getServerLocale();
  const me = await requireUser("/teacher");
  const day = await scall((c) => c.GET("/api/v1/attendance/sections", { cache: "no-store", signal: signal() }));
  if (day.kind !== "ok") return <AttendanceProblem result={day} />;
  const school = await getCurrentTenant();
  // Daily jobs in plain words, one tap — each tile gated by the same flag +
  // permission checks its page/menu enforces (lib/home/tasks.ts).
  const tasks = teacherTasks({
    diary: diaryEnabled(school) && (can(me.permissions, "diary.view") || canWriteDiary(me.permissions)),
    messages: chatEnabled(school) && can(me.permissions, "chat.view"),
    timetable: timetableEnabled(school) && can(me.permissions, "timetable.view"),
  });
  return (
    <div className="flex flex-col gap-4">
      <div>
        <h1 className="text-xl font-semibold">
          {attendanceOnly ? t("nav.attendance") : t("teacher.hello", { name: me.username })}
        </h1>
        <p className="text-sm text-muted-foreground">
          {attendanceOnly
            ? t("teacher.chooseClassAttendance")
            : t("teacher.today", { date: formatDate(day.data.today, locale) })}
        </p>
      </div>
      {attendanceOnly ? null : <TaskTiles tasks={tasks} />}
      {day.data.sections.length === 0 ? (
        <Card>
          <CardTitle>{t("teacher.noClassTitle")}</CardTitle>
          <CardDescription>{t("teacher.noClassBody")}</CardDescription>
        </Card>
      ) : (
        <ul className="flex flex-col gap-3">
          {day.data.sections.map((s) => (
            <li key={s.section_id}>
              <SectionCard section={s} href={`/teacher/attendance?section=${s.section_id}`} />
            </li>
          ))}
        </ul>
      )}
      {/* Now-and-then links below today's classes, so marking attendance is
          never pushed down the page by personal/rare doors. */}
      {leaveEnabled(school) ? (
        <Suspense fallback={null}>
          <LeaveCount href="/teacher/attendance/leave" />
        </Suspense>
      ) : null}
      {!attendanceOnly && staffLeaveEnabled(school) ? (
        <Suspense fallback={null}>
          <MyLeaveLink href="/teacher/my-leave" />
        </Suspense>
      ) : null}
      {!attendanceOnly && teachingAssignmentsEnabled(school) ? (
        <Suspense fallback={null}>
          <MyClassesLink href="/teacher/my-classes" />
        </Suspense>
      ) : null}
      {!attendanceOnly && staffProfileEnabled(school) ? (
        <Suspense fallback={null}>
          <MyProfileLink href="/teacher/my-profile" />
        </Suspense>
      ) : null}
    </div>
  );
}
