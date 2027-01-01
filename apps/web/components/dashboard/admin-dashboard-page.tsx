import { DashboardRetryButton, DashboardView } from "@/components/dashboard/dashboard-view";
import { NoAccess } from "@/components/school/server-bits";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { getServerT } from "@/lib/i18n-server";
import { settingsUser } from "@/lib/school/access";
import { scall, signal } from "@/lib/school/api";
import { setupSteps } from "@/lib/dashboard/summary";
import { dashboardTasks } from "@/lib/dashboard/tasks";
import { announcementsEnabled } from "@/lib/announcements/flags";
import { diaryEnabled } from "@/lib/diary/flags";
import { diaryHref } from "@/lib/diary/rules";
import { leaveEnabled } from "@/lib/leave/flags";
import { attendanceHref } from "@/lib/school/permissions";
import { getCurrentTenant } from "@/lib/tenant";
import { can } from "@/lib/school/permissions";

/** API mode, flag `admin_dashboard` on: today's numbers from GET /dashboard/summary.
 *  The API scopes every block to the caller's permissions and branches; a login with
 *  none of the four view permissions gets the no-access card, never partial data. */
export async function AdminDashboardPage() {
  const t = await getServerT();
  const me = await settingsUser("/admin"); // cached session; also sends parents to their app
  // Getting-started checklist: class/section/subject counts are not in the summary,
  // so read the existing academics lists when this login may view them.
  const academics = can(me.permissions, "academics.view");
  const [r, classes, subjects] = await Promise.all([
    scall((c) => c.GET("/api/v1/dashboard/summary", { cache: "no-store", signal: signal() })),
    academics ? scall((c) => c.GET("/api/v1/students/classes", { cache: "no-store", signal: signal() })) : null,
    academics ? scall((c) => c.GET("/api/v1/students/subjects", { cache: "no-store", signal: signal() })) : null,
  ]);
  if (r.kind === "forbidden") return <NoAccess />;
  if (r.kind !== "ok") {
    return (
      <Card role="alert" className="flex flex-col items-start gap-2 rounded-2xl">
        <CardTitle className="text-base">{t("sch.loadFailed.title")}</CardTitle>
        <CardDescription>{t("sch.loadFailed.body")}</CardDescription>
        <DashboardRetryButton />
      </Card>
    );
  }
  // Collect needs fees.manage (the collect page and API enforce it): a fees.view-only
  // login is not offered a link that only leads to the no-access card.
  const steps = setupSteps({
    classes: classes?.kind === "ok" ? classes.data.length : null,
    sections:
      classes?.kind === "ok"
        ? classes.data.reduce((sum, c) => sum + c.sections.length, 0)
        : (r.data.attendance_today?.sections_total ?? null),
    subjects: subjects?.kind === "ok" ? subjects.data.length : null,
    teachers: r.data.people?.staff_active ?? null,
    students: r.data.people?.students_active ?? null,
  });
  // Daily-job actions: each boolean mirrors the target page's own guard
  // (permission + flag/module), so no action leads to a no-access card.
  const school = await getCurrentTenant();
  const tasks = dashboardTasks({
    attendance: attendanceHref(me.permissions) === "/admin/attendance",
    collectFees: can(me.permissions, "fees.manage"),
    addStudent: can(me.permissions, "students.manage"),
    sendNotice: announcementsEnabled(school) && can(me.permissions, "announcements.manage"),
    diaryHref: diaryEnabled(school) ? diaryHref(me.permissions) : null,
    leave: leaveEnabled(school) && can(me.permissions, "attendance.view"),
  });
  return <DashboardView summary={r.data} canCollect={can(me.permissions, "fees.manage")} setupSteps={steps} tasks={tasks} />;
}

/** Loading shape of the dashboard, so the page does not jump when the numbers land. */
export async function DashboardSkeleton() {
  const t = await getServerT();
  return (
    <div role="status" aria-label={t("app.loading")} className="flex min-w-0 flex-col gap-4">
      <div aria-hidden="true" className="animate-pulse rounded-2xl border bg-card p-4 md:p-6">
        <div className="h-8 w-44 max-w-full rounded-md bg-muted" />
        <div className="mt-2 h-4 w-56 max-w-full rounded-md bg-muted" />
        <div className="mt-3 h-8 w-72 max-w-full rounded-full bg-muted" />
      </div>
      <div aria-hidden="true" className="grid animate-pulse grid-cols-2 gap-3">
        <div className="h-28 rounded-2xl border bg-card p-4">
          <div className="h-3 w-20 max-w-full rounded bg-muted" />
          <div className="mt-3 h-9 w-24 max-w-full rounded-md bg-muted" />
        </div>
        <div className="h-28 rounded-2xl border bg-card p-4">
          <div className="h-3 w-20 max-w-full rounded bg-muted" />
          <div className="mt-3 h-9 w-24 max-w-full rounded-md bg-muted" />
        </div>
      </div>
      <div aria-hidden="true" className="grid animate-pulse gap-4 lg:grid-cols-2">
        <div className="h-56 rounded-2xl border bg-card p-4">
          <div className="h-4 w-36 max-w-full rounded bg-muted" />
          <div className="mt-4 h-10 w-28 max-w-full rounded-md bg-muted" />
          <div className="mt-4 h-3.5 w-full rounded-full bg-muted" />
          <div className="mt-4 h-4 w-3/4 rounded bg-muted" />
        </div>
        <div className="h-56 rounded-2xl border bg-card p-4">
          <div className="h-4 w-36 max-w-full rounded bg-muted" />
          <div className="mt-4 h-10 w-44 max-w-full rounded-md bg-muted" />
          <div className="mt-4 h-3.5 w-full rounded-full bg-muted" />
          <div className="mt-4 h-4 w-3/4 rounded bg-muted" />
        </div>
      </div>
    </div>
  );
}
