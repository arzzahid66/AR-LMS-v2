"use client";

import { useLocale, useT } from "@/components/locale-provider";
import Link from "next/link";
import { FeeStatusBadge } from "@/components/admin/badges";
import { useSchoolStore } from "@/components/admin/school-store";
import { ChildSwitcher, useChild } from "@/components/parent/child-switcher";
import { AttendanceBadge } from "@/components/parent/attendance-badge";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { recordFor } from "@/lib/attendance";
import { challanStatus, challanStudentId, payableMinor } from "@/lib/fees";
import { formatDate, formatDateTime } from "@/lib/format";
import { formatRupees } from "@/lib/money";
import { fullName } from "@/lib/school";

/** Parent home for the selected child: today's attendance and dues (each only if its module is on).
 *  Announcements need their feature flag too, which the mock prototype never has, so no card here. */
export function ParentHome() {
  const { modules } = useSchoolStore();
  const child = useChild();

  return (
    <div className="flex w-full max-w-5xl flex-col gap-4">
      <ChildSwitcher />
      {child ? (
        <>
          <h1 className="text-heading font-bold tracking-tight">{fullName(child)}</h1>
          {modules.includes("attendance") ? <TodayCard studentId={child.id} /> : null}
          {modules.includes("fees") ? <DuesCard studentId={child.id} /> : null}
        </>
      ) : null}
    </div>
  );
}

function TodayCard({ studentId }: { studentId: string }) {
  const t = useT();
  const locale = useLocale() ?? "en";
  const { data } = useSchoolStore();
  const record = recordFor(data, studentId, data.today);
  return (
    <Card>
      <div className="flex items-center justify-between gap-3">
        <CardTitle>{t("parent.today")}</CardTitle>
        {record ? <AttendanceBadge status={record.status} /> : null}
      </div>
      <CardDescription>
        {record ? t("parent.markedAt", { time: formatDateTime(record.marked_at, locale) }) : t("parent.notMarkedYet")}
      </CardDescription>
      <Link href="/parent/attendance" className="mt-2 inline-flex min-h-11 items-center text-sm font-medium underline">
        {t("parent.seeCalendar")}
      </Link>
    </Card>
  );
}

function DuesCard({ studentId }: { studentId: string }) {
  const t = useT();
  const locale = useLocale() ?? "en";
  const { data } = useSchoolStore();
  const challans = data.challans
    .filter((c) => challanStudentId(data, c.id) === studentId)
    .sort((a, b) => b.period.localeCompare(a.period));
  const latest = challans[0];
  // The latest challan carries older unpaid ones, so its "to pay now" is the full amount due.
  const due = latest ? payableMinor(data, latest.id) : 0;
  const overdue = challans.some((c) => challanStatus(data, c, data.today) === "overdue");

  return (
    <Card>
      <div className="flex items-center justify-between gap-3">
        <CardTitle>{t("parent.dues")}</CardTitle>
        {overdue ? <FeeStatusBadge status="overdue" /> : null}
      </div>
      {latest ? (
        <>
          <p className="mt-2 text-kpi font-bold tabular-nums tracking-tight" dir="ltr">
            {formatRupees(due)}
          </p>
          <CardDescription>
            {due > 0 ? t("parent.dueBy", { date: formatDate(latest.due_date, locale) }) : t("parent.allPaid")}
          </CardDescription>
        </>
      ) : (
        <CardDescription>{t("parent.noChallans")}</CardDescription>
      )}
      <Link href="/parent/fees" className="mt-2 inline-flex min-h-11 items-center text-sm font-medium underline">
        {t("parent.seeFees")}
      </Link>
    </Card>
  );
}
