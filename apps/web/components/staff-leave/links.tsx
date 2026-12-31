import Link from "next/link";
import { Pill, RowLink } from "@/components/school/bits";
import { getServerT } from "@/lib/i18n-server";
import { scall, signal } from "@/lib/school/api";

/** The way to one's own leave. Hidden when this login has no linked staff record (the API says so). */
export async function MyLeaveLink({ href, className }: { href: string; className?: string }) {
  const t = await getServerT();
  const r = await scall((c) =>
    c.GET("/api/v1/attendance/staff/my-leave-requests", { params: { query: { page_size: 1 } }, cache: "no-store", signal: signal() }),
  );
  if (r.kind === "forbidden") return null;
  if (className) {
    return (
      <Link href={href} className={className}>
        {t("slv.title")}
      </Link>
    );
  }
  return (
    <RowLink href={href}>
      <span className="min-w-0 break-words font-semibold">{t("slv.title")}</span>
    </RowLink>
  );
}

/** The way to staff leave requests from the staff sheet, with how many are waiting. */
export async function StaffLeaveCount() {
  const t = await getServerT();
  const r = await scall((c) =>
    c.GET("/api/v1/attendance/staff/leave-requests", { params: { query: { page_size: 1 } }, cache: "no-store", signal: signal() }),
  );
  if (r.kind === "forbidden") return null;
  const waiting = r.kind === "ok" ? r.data.waiting : null;
  return (
    <RowLink href="/admin/attendance/staff/leave">
      <span className="flex items-center justify-between gap-3" data-testid="staff-leave-count">
        <span className="min-w-0 break-words font-semibold">{t("slv.office.title")}</span>
        {waiting === null ? null : (
          <Pill tone={waiting > 0 ? "warn" : "muted"}>{waiting > 0 ? t("lv.school.waiting", { count: String(waiting) }) : t("lv.school.noneWaiting")}</Pill>
        )}
      </span>
    </RowLink>
  );
}
