import { formatDate } from "@/lib/format";
import { getT, type Locale, type Translate } from "@/lib/i18n";
import type { LeaveStatus } from "@/lib/leave/rules";
import type { Leave, Status } from "@/lib/roll-call/sheet";

// Shared by the parent's and the school's leave screens.
export const LEAVE_TONE: Record<LeaveStatus, string> = {
  pending: "bg-warning text-warning-foreground",
  approved: "bg-success text-success-foreground",
  rejected: "bg-danger text-danger-foreground",
  withdrawn: "bg-muted text-foreground",
};

export function leaveDays(t: Translate, locale: Locale, r: { from_date: string; to_date: string; days: number }): string {
  if (r.days === 1) return t("lv.oneDay", { date: formatDate(r.from_date, locale) });
  return t("lv.days", { from: formatDate(r.from_date, locale), to: formatDate(r.to_date, locale), days: String(r.days) });
}

/** Next to a person on a sheet: approved leave (preselected LV, or a differing saved mark) or a waiting ask. */
export function LeaveHint({ leave, saved, current, locale }: { leave: Leave; saved: Status | null; current: Status | null; locale?: Locale }) {
  const t = getT(locale);
  if (leave === "pending") return <p className="text-xs font-medium text-muted-foreground">{t("lv.sheet.asked")}</p>;
  if (leave !== "approved") return null;
  if (saved && saved !== "LV" && current !== "LV") {
    return (
      <p className="rounded-md bg-warning px-2 py-1 text-xs font-medium text-warning-foreground">
        {t("lv.sheet.differs", { status: t(`rc.status.${saved}`) })}
      </p>
    );
  }
  return <span className="inline-block rounded-full border border-current px-2 py-0.5 text-xs font-medium">{t("lv.sheet.approved")}</span>;
}
