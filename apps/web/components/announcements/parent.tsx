import Link from "next/link";
import { AnnouncementCard, AnnouncementsEmpty, AnnouncementsPager } from "@/components/announcements/bits";
import { ParentAnnouncementAlertsHint } from "@/components/parent/api-alerts";
import { ChildSwitch, PartFailed, childName, loadChild } from "@/components/parent/api-shared";
import { PageHeader } from "@/components/school/bits";
import { LoadProblem } from "@/components/school/server-bits";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";
import { groupByDay } from "@/lib/announcements/rules";
import { formatDateTime, formatLongDate } from "@/lib/format";
import { getServerLocale, getServerT } from "@/lib/i18n-server";
import { getChildAnnouncements } from "@/lib/parent/data";
import { PARENT_SHELL } from "@/lib/parent/shell";
import { cn } from "@/lib/utils";

/** Parent announcements for the selected child, newest first, grouped by day. */
export async function ParentAnnouncementsPage({ childId, page }: { childId: string | undefined; page: number }) {
  const t = await getServerT();
  const locale = await getServerLocale();
  const { stop, child, items } = await loadChild("/parent/announcements", childId);
  if (!child) return stop;
  const result = await getChildAnnouncements(child.id, page);
  const header = (
    <PageHeader title={t("ann.title")} description={t("ann.parent.desc", { name: childName(child) })} />
  );
  const shell = PARENT_SHELL;
  if (result.kind !== "ok") {
    return (
      <div className={shell}>
        {header}
        <ChildSwitch items={items} current={child.id} path="/parent/announcements" />
        <LoadProblem result={result} />
      </div>
    );
  }
  const data = result.data;
  const href = (p: number) => `/parent/announcements?child=${child.id}${p > 1 ? `&page=${p}` : ""}`;
  return (
    <div className={shell}>
      {header}
      <ChildSwitch items={items} current={child.id} path="/parent/announcements" />
      <ParentAnnouncementAlertsHint />
      {data.items.length === 0 ? (
        <AnnouncementsEmpty />
      ) : (
        groupByDay(data.items).map((group) => (
          <section key={group.day} className="flex flex-col gap-3">
            <h2 className="text-sm font-semibold text-muted-foreground">{formatLongDate(group.day, locale)}</h2>
            <ul className="grid gap-3 lg:grid-cols-2">
              {group.items.map((item) => (
                <li key={item.id}>
                  <AnnouncementCard item={item} />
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

/** Parent home: the selected child's latest notices (three) and the way to all of them. */
export async function ParentAnnouncementsCard({ childId }: { childId: string }) {
  const t = await getServerT();
  const locale = await getServerLocale();
  const result = await getChildAnnouncements(childId, 1, 3);
  if (result.kind === "forbidden") return null; // switched off between the flag check and here
  return (
    <Card className="flex flex-col gap-3" data-testid="announcements-card">
      <CardTitle>{t("nav.announcements")}</CardTitle>
      {result.kind !== "ok" ? (
        <PartFailed />
      ) : result.data.items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("parent.noAnnouncements")}</p>
      ) : (
        <ul className="flex flex-col divide-y">
          {result.data.items.map((item) => (
            <li key={item.id} className="flex flex-col gap-0.5 py-2.5 first:pt-0 last:pb-0">
              <p className="font-medium leading-snug">
                <bdi>{item.title}</bdi>
              </p>
              <p className="line-clamp-2 whitespace-pre-wrap text-sm text-muted-foreground">
                <bdi>{item.body}</bdi>
              </p>
              <p className="text-xs text-muted-foreground">{formatDateTime(item.publish_at, locale)}</p>
            </li>
          ))}
        </ul>
      )}
      <Link href={`/parent/announcements?child=${childId}`} className={cn(buttonVariants({ variant: "outline" }), "mt-auto")}>
        {t("ann.parent.seeAll")}
      </Link>
    </Card>
  );
}
