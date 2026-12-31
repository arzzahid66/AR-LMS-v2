import { Pill } from "@/components/school/bits";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import type { DiaryEntry } from "@/lib/diary/rules";
import { formatDate } from "@/lib/format";
import { getServerLocale, getServerT } from "@/lib/i18n-server";
import { cn } from "@/lib/utils";

/**
 * One diary entry, read-only (parent list, office list, a locked teacher slot).
 * `showSection` adds the class-section (office/teacher); parents already know it.
 */
export async function DiaryCard({ entry, showSection = false, bare = false }: { entry: DiaryEntry; showSection?: boolean; bare?: boolean }) {
  const t = await getServerT();
  const locale = await getServerLocale();
  return (
    <Card className={cn("flex flex-col gap-2", bare ? "border-0 p-0 shadow-none md:p-0" : "border-s-4 border-s-primary")} data-testid="diary-entry">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <CardTitle className="min-w-0 text-base">
          <bdi>{entry.subject_name}</bdi>
          {showSection ? (
            <span className="font-medium text-muted-foreground">
              {" · "}
              <bdi>
                {entry.class_name} - {entry.section_name}
              </bdi>
            </span>
          ) : null}
        </CardTitle>
        <span className="flex flex-wrap items-center gap-1.5">
          {entry.due_date ? <Pill>{t("diary.due", { date: formatDate(entry.due_date, locale) })}</Pill> : null}
          {entry.editable ? null : <Pill tone="warn">{t("diary.locked")}</Pill>}
        </span>
      </div>
      <p className="whitespace-pre-wrap text-sm leading-relaxed">
        <bdi>{entry.homework}</bdi>
      </p>
      {entry.note ? (
        <p className="whitespace-pre-wrap rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground">
          <bdi>{entry.note}</bdi>
        </p>
      ) : null}
      <p className="text-xs text-muted-foreground">
        {formatDate(entry.entry_date, locale)}
        {entry.author_name ? <> · {t("diary.by", { name: entry.author_name })}</> : null}
      </p>
    </Card>
  );
}

export async function DiaryEmpty({ hint = true }: { hint?: boolean }) {
  const t = await getServerT();
  return (
    <Card className="flex flex-col items-start gap-1">
      <CardTitle className="text-base">{t("diary.none")}</CardTitle>
      {hint ? <CardDescription>{t("diary.noneHint")}</CardDescription> : null}
    </Card>
  );
}

/** Loading placeholder shaped like the list, so the page does not jump. */
export async function DiarySkeleton() {
  const t = await getServerT();
  return (
    <div className="flex w-full flex-col gap-3" role="status" aria-label={t("app.loading")}>
      <div className="h-7 w-48 animate-pulse rounded-md bg-muted" />
      {[0, 1, 2].map((i) => (
        <div key={i} className={cn("flex flex-col gap-2 rounded-xl border bg-card p-4 shadow-sm")}>
          <div className="h-5 w-2/3 animate-pulse rounded bg-muted" />
          <div className="h-4 w-full animate-pulse rounded bg-muted" />
          <div className="h-4 w-1/3 animate-pulse rounded bg-muted" />
        </div>
      ))}
    </div>
  );
}
