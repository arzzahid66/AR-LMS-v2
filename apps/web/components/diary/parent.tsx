import Link from "next/link";
import { AnnouncementsPager } from "@/components/announcements/bits";
import { DiaryCard, DiaryEmpty } from "@/components/diary/bits";
import { ParentDiaryAlertsHint } from "@/components/parent/api-alerts";
import { ChildSwitch, PartFailed, childName, loadChild } from "@/components/parent/api-shared";
import { PageHeader } from "@/components/school/bits";
import { LoadProblem } from "@/components/school/server-bits";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";
import { groupEntriesByDay } from "@/lib/diary/rules";
import { formatDate, formatLongDate } from "@/lib/format";
import { getServerLocale, getServerT } from "@/lib/i18n-server";
import { getChildDiary } from "@/lib/parent/data";
import { PARENT_SHELL } from "@/lib/parent/shell";
import { cn } from "@/lib/utils";

/** Parent diary for the selected child: their section's homework, newest first, grouped by day. */
export async function ParentDiaryPage({ childId, page }: { childId: string | undefined; page: number }) {
  const t = await getServerT();
  const locale = await getServerLocale();
  const { stop, child, items } = await loadChild("/parent/diary", childId);
  if (!child) return stop;
  const result = await getChildDiary(child.id, page);
  const header = <PageHeader title={t("diary.title")} description={t("diary.parent.desc", { name: childName(child) })} />;
  const shell = PARENT_SHELL;
  if (result.kind !== "ok") {
    return (
      <div className={shell}>
        {header}
        <ChildSwitch items={items} current={child.id} path="/parent/diary" />
        <LoadProblem result={result} />
      </div>
    );
  }
  const data = result.data;
  const href = (p: number) => `/parent/diary?child=${child.id}${p > 1 ? `&page=${p}` : ""}`;
  return (
    <div className={shell}>
      {header}
      <ChildSwitch items={items} current={child.id} path="/parent/diary" />
      <ParentDiaryAlertsHint />
      {data.items.length === 0 ? (
        <DiaryEmpty />
      ) : (
        groupEntriesByDay(data.items).map((group) => (
          <section key={group.day} className="flex flex-col gap-3">
            <h2 className="text-sm font-semibold text-muted-foreground">{formatLongDate(group.day, locale)}</h2>
            <ul className="grid gap-3 lg:grid-cols-2">
              {group.items.map((entry) => (
                <li key={entry.id}>
                  <DiaryCard entry={entry} />
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
      <AnnouncementsPager page={page} total={data.total} pageSize={data.page_size} href={href} />
    </div>
  );
}

/** Parent home: the selected child's latest homework (three entries) and the way to all of it. */
export async function ParentDiaryCard({ childId }: { childId: string }) {
  const t = await getServerT();
  const locale = await getServerLocale();
  const result = await getChildDiary(childId, 1, 3);
  if (result.kind === "forbidden") return null; // switched off between the flag check and here
  return (
    <Card className="flex flex-col gap-3" data-testid="diary-card">
      <CardTitle>{t("nav.diary")}</CardTitle>
      {result.kind !== "ok" ? (
        <PartFailed />
      ) : result.data.items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("diary.parent.none")}</p>
      ) : (
        <ul className="flex flex-col divide-y">
          {result.data.items.map((entry) => (
            <li key={entry.id} className="flex flex-col gap-0.5 py-2.5 first:pt-0 last:pb-0">
              <p className="font-medium leading-snug">
                <bdi>{entry.subject_name}</bdi>
                <span className="font-normal text-muted-foreground"> · {formatDate(entry.entry_date, locale)}</span>
              </p>
              <p className="line-clamp-2 whitespace-pre-wrap text-sm text-muted-foreground">
                <bdi>{entry.homework}</bdi>
              </p>
              {entry.due_date ? (
                <p className="text-xs text-muted-foreground">{t("diary.due", { date: formatDate(entry.due_date, locale) })}</p>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      <Link href={`/parent/diary?child=${childId}`} className={cn(buttonVariants({ variant: "outline" }), "mt-auto")}>
        {t("diary.parent.seeAll")}
      </Link>
    </Card>
  );
}
