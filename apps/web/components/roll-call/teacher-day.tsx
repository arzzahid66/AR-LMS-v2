import { Suspense } from "react";
import { AttendanceProblem } from "@/components/roll-call/server-bits";
import { LeaveCount } from "@/components/roll-call/leave-count";
import { MyLeaveLink } from "@/components/staff-leave/links";
import { SectionCard } from "@/components/roll-call/section-card";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { requireUser } from "@/lib/auth/api";
import { formatDate } from "@/lib/format";
import { getServerLocale, getServerT } from "@/lib/i18n-server";
import { leaveEnabled } from "@/lib/leave/flags";
import { staffLeaveEnabled } from "@/lib/staff-leave/flags";
import { MyProfileLink } from "@/components/students/staff-profile-page";
import { MyClassesLink } from "@/components/students/my-classes-page";
import { staffProfileEnabled, teachingAssignmentsEnabled } from "@/lib/students/flags";
import { scall, signal } from "@/lib/school/api";
import { getCurrentTenant } from "@/lib/tenant";

/** API mode: the signed-in teacher's sections today. The API decides which sections those are. */
export async function ApiTeacherDay() {
  const t = await getServerT();
  const locale = await getServerLocale();
  const me = await requireUser("/teacher");
  const day = await scall((c) => c.GET("/api/v1/attendance/sections", { cache: "no-store", signal: signal() }));
  if (day.kind !== "ok") return <AttendanceProblem result={day} />;
  return (
    <div className="flex flex-col gap-4">
      <div>
        <h1 className="text-xl font-semibold">{t("teacher.hello", { name: me.username })}</h1>
        <p className="text-sm text-muted-foreground">{t("teacher.today", { date: formatDate(day.data.today, locale) })}</p>
      </div>
      {leaveEnabled(await getCurrentTenant()) ? (
        <Suspense fallback={null}>
          <LeaveCount href="/teacher/attendance/leave" />
        </Suspense>
      ) : null}
      {staffLeaveEnabled(await getCurrentTenant()) ? (
        <Suspense fallback={null}>
          <MyLeaveLink href="/teacher/my-leave" />
        </Suspense>
      ) : null}
      {teachingAssignmentsEnabled(await getCurrentTenant()) ? (
        <Suspense fallback={null}>
          <MyClassesLink href="/teacher/my-classes" />
        </Suspense>
      ) : null}
      {staffProfileEnabled(await getCurrentTenant()) ? (
        <Suspense fallback={null}>
          <MyProfileLink href="/teacher/my-profile" />
        </Suspense>
      ) : null}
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
    </div>
  );
}
