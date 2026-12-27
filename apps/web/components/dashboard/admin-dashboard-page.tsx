import { DashboardRetryButton, DashboardView } from "@/components/dashboard/dashboard-view";
import { NoAccess } from "@/components/school/bits";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { getT } from "@/lib/i18n";
import { settingsUser } from "@/lib/school/access";
import { scall, signal } from "@/lib/school/api";
import { can } from "@/lib/school/permissions";

/** API mode, flag `admin_dashboard` on: today's numbers from GET /dashboard/summary.
 *  The API scopes every block to the caller's permissions and branches; a login with
 *  none of the four view permissions gets the no-access card, never partial data. */
export async function AdminDashboardPage() {
  const t = getT();
  const me = await settingsUser("/admin"); // cached session; also sends parents to their app
  const r = await scall((c) => c.GET("/api/v1/dashboard/summary", { cache: "no-store", signal: signal() }));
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
  return <DashboardView summary={r.data} canCollect={can(me.permissions, "fees.manage")} />;
}

/** Loading shape of the dashboard, so the page does not jump when the numbers land. */
export function DashboardSkeleton() {
  const t = getT();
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
