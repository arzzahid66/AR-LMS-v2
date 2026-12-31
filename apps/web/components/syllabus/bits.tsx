import { Pill } from "@/components/school/bits";
import { formatDate } from "@/lib/format";
import { getServerLocale, getServerT } from "@/lib/i18n-server";
import { progressPercent } from "@/lib/syllabus/rules";
import { cn } from "@/lib/utils";

/** Coverage bar with the percent and covered/total beside it (never colour alone). */
export async function ProgressBar({
  percent,
  covered,
  total,
  label,
  highlight = false,
  showLabel = true,
}: {
  percent: number;
  covered: number;
  total: number;
  label: string;
  highlight?: boolean;
  /** False when the card title already names it (parent subject cards). */
  showLabel?: boolean;
}) {
  const t = await getServerT();
  const value = progressPercent(percent);
  return (
    <div className={cn("flex flex-col gap-1.5", highlight && "rounded-xl border border-s-4 border-s-primary bg-background p-3")}>
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        {showLabel ? <span className="min-w-0 flex-1 break-words text-sm font-semibold">{label}</span> : <span className="flex-1" />}
        <span className="text-sm font-semibold tabular-nums">{value}%</span>
        <span className="text-xs text-muted-foreground tabular-nums">
          {t("syl.progressLine", { covered: String(covered), total: String(total) })}
        </span>
      </div>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(value)}
        className="h-2.5 overflow-hidden rounded-full bg-muted"
      >
        <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${value}%` }} />
      </div>
    </div>
  );
}

/** Covered tick line for one topic (office with a section, and parents). */
export async function CoveredLine({
  coveredOn,
  coveredByName,
  note,
}: {
  coveredOn: string | null;
  coveredByName: string | null;
  note: string | null;
}) {
  const t = await getServerT();
  const locale = await getServerLocale();
  if (!coveredOn) return <Pill tone="warn">{t("syl.notCovered")}</Pill>;
  return (
    <span className="flex flex-wrap items-center gap-2">
      <Pill tone="good">✓ {t("syl.covered")}</Pill>
      <span className="text-xs text-muted-foreground">
        {coveredByName
          ? t("syl.coveredBy", { date: formatDate(coveredOn, locale), name: coveredByName })
          : t("syl.coveredOn", { date: formatDate(coveredOn, locale) })}
        {note ? ` · ${note}` : ""}
      </span>
    </span>
  );
}
