import { getT, type Locale } from "@/lib/i18n";
import { STATUSES, type Status } from "@/lib/roll-call/sheet";
import { cn } from "@/lib/utils";

export const STATUS_TONE: Record<Status, string> = {
  P: "bg-success text-success-foreground",
  A: "bg-danger text-danger-foreground",
  L: "bg-warning text-warning-foreground",
  LV: "bg-muted text-foreground",
  HD: "bg-primary/10 text-foreground",
};

export function StatusChips({ counts, hideZero, locale }: { counts: Record<Status, number>; hideZero?: boolean; locale?: Locale }) {
  const t = getT(locale);
  return (
    <span className="flex flex-wrap gap-1.5 text-xs font-medium">
      {STATUSES.filter((s) => !hideZero || counts[s] > 0).map((s) => (
        <span key={s} className={cn("rounded-full px-2 py-0.5", STATUS_TONE[s])}>
          {t(`rc.status.${s}`)}: {counts[s]}
        </span>
      ))}
    </span>
  );
}
