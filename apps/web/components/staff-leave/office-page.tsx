import Link from "next/link";
import { PageHeader } from "@/components/school/bits";
import { LoadProblem, NoAccess } from "@/components/school/server-bits";
import { StaffLeaveList } from "@/components/staff-leave/office-list";
import { buttonVariants } from "@/components/ui/button";
import { requireUser } from "@/lib/auth/api";
import { getServerT } from "@/lib/i18n-server";
import { LEAVE_STATUSES, statusParam } from "@/lib/leave/rules";
import { pageCount, pageParam } from "@/lib/parent/views";
import { scall, signal } from "@/lib/school/api";
import { can } from "@/lib/school/permissions";
import { staffBranches } from "@/lib/staff-attendance/access";
import { cn } from "@/lib/utils";

const PAGE_SIZE = 20;
const PATH = "/admin/attendance/staff/leave";

/** Staff leave requests of the branches this user may see, waiting first. */
export async function StaffLeaveOfficePage({ status, page }: { status?: string; page?: string }) {
  const t = await getServerT();
  const me = await requireUser(PATH);
  if (!can(me.permissions, "staff.view")) return <NoAccess />;
  const filter = statusParam(status);
  const number = pageParam(page);
  const [result, branches] = await Promise.all([
    scall((c) =>
      c.GET("/api/v1/attendance/staff/leave-requests", {
        params: { query: { status: filter, page: number, page_size: PAGE_SIZE } },
        cache: "no-store",
        signal: signal(),
      }),
    ),
    staffBranches(me),
  ]);
  const header = <PageHeader title={t("slv.office.title")} back={{ href: "/admin/attendance/staff", label: t("rc.backDay") }} />;
  if (result.kind !== "ok") {
    return (
      <>
        {header}
        <LoadProblem result={result} />
      </>
    );
  }
  const { items, total, page_size, waiting, today } = result.data;
  const pages = pageCount(total, page_size);
  const branchNames = Object.fromEntries(branches.map((b) => [b.id, b.name]));
  const to = (next: { status?: string; page?: number }) => {
    const q = new URLSearchParams();
    if (next.status) q.set("status", next.status);
    if (next.page && next.page > 1) q.set("page", String(next.page));
    return q.size ? `${PATH}?${q}` : PATH;
  };

  return (
    <div className="flex w-full flex-col gap-3 [overflow-wrap:anywhere]">
      {header}
      <p className="text-sm font-medium" data-testid="staff-leave-waiting">
        {waiting > 0 ? t("lv.school.waiting", { count: String(waiting) }) : t("lv.school.noneWaiting")}
      </p>
      <nav aria-label={t("lv.school.filter")} className="flex flex-wrap gap-2">
        {[undefined, ...LEAVE_STATUSES].map((s) => (
          <Link
            key={s ?? "all"}
            href={to({ status: s })}
            aria-current={s === filter ? "true" : undefined}
            className={cn(buttonVariants({ variant: s === filter ? "default" : "outline" }), "rounded-full")}
          >
            {s ? t(`lv.status.${s}`) : t("lv.school.all")}
          </Link>
        ))}
      </nav>
      {/* key: a message about one filter or page does not follow to another */}
      <StaffLeaveList
        key={`${filter ?? "all"}-${number}`}
        items={items}
        today={today}
        canManage={can(me.permissions, "staff.manage")}
        branchNames={branchNames}
      />
      {pages > 1 || number > 1 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          {number > 1 ? (
            <Link href={to({ status: filter, page: Math.min(number - 1, pages) })} className={buttonVariants({ variant: "outline" })}>
              {t("lv.school.prev")}
            </Link>
          ) : null}
          <span>{t("pp.pageOf", { page: String(number), pages: String(pages) })}</span>
          {number < pages ? (
            <Link href={to({ status: filter, page: number + 1 })} className={buttonVariants({ variant: "outline" })}>
              {t("lv.school.next")}
            </Link>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
