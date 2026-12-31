import Link from "next/link";
import { Pill } from "@/components/school/bits";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { audienceLabel, type Announcement } from "@/lib/announcements/rules";
import { formatDateTime } from "@/lib/format";
import { getServerLocale, getServerT } from "@/lib/i18n-server";
import { pageCount } from "@/lib/parent/views";
import { cn } from "@/lib/utils";

/** Who a notice is for, plus "Scheduled" while it has not gone out yet. */
export async function AudiencePills({ item, roleNames }: { item: Announcement; roleNames?: ReadonlyMap<string, string> }) {
  const t = await getServerT();
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      <Pill>
        <bdi>{audienceLabel(t, item, roleNames)}</bdi>
      </Pill>
      {item.is_published ? null : <Pill tone="warn">{t("ann.scheduled")}</Pill>}
    </span>
  );
}

/** One notice, read-only (staff inbox, parent list, home card). */
export async function AnnouncementCard({ item, roleNames }: { item: Announcement; roleNames?: ReadonlyMap<string, string> }) {
  const t = await getServerT();
  const locale = await getServerLocale();
  return (
    <Card className="flex flex-col gap-2 border-s-4 border-s-primary" data-testid="announcement">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <CardTitle className="min-w-0 text-base">
          <bdi>{item.title}</bdi>
        </CardTitle>
        <AudiencePills item={item} roleNames={roleNames} />
      </div>
      <p className="whitespace-pre-wrap text-sm leading-relaxed">
        <bdi>{item.body}</bdi>
      </p>
      <p className="text-xs text-muted-foreground">
        {item.is_published
          ? t("ann.publishedOn", { date: formatDateTime(item.publish_at, locale) })
          : t("ann.scheduledFor", { date: formatDateTime(item.publish_at, locale) })}
      </p>
    </Card>
  );
}

/** One office list row: the whole card opens the announcement. */
export async function AnnouncementRow({ item, roleNames }: { item: Announcement; roleNames?: ReadonlyMap<string, string> }) {
  const t = await getServerT();
  const locale = await getServerLocale();
  return (
    <Link
      href={`/admin/announcements/${item.id}`}
      className="flex min-h-11 flex-col gap-2 rounded-xl border border-s-4 border-s-primary bg-card p-4 text-card-foreground shadow-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      data-testid="announcement-row"
    >
      <span className="flex flex-wrap items-start justify-between gap-2">
        <span className="min-w-0 text-base font-semibold leading-tight">
          <bdi>{item.title}</bdi>
        </span>
        <AudiencePills item={item} roleNames={roleNames} />
      </span>
      <span className="line-clamp-2 whitespace-pre-wrap text-sm text-muted-foreground">
        <bdi>{item.body}</bdi>
      </span>
      <span className="text-xs text-muted-foreground">
        {item.is_published
          ? t("ann.publishedOn", { date: formatDateTime(item.publish_at, locale) })
          : t("ann.scheduledFor", { date: formatDateTime(item.publish_at, locale) })}
      </span>
    </Link>
  );
}

export async function AnnouncementsEmpty() {
  const t = await getServerT();
  return (
    <Card className="flex flex-col items-start gap-1">
      <CardTitle className="text-base">{t("ann.none")}</CardTitle>
      <CardDescription>{t("ann.noneHint")}</CardDescription>
    </Card>
  );
}

/** Newer/Older pager; `href` builds the page link keeping the current filters/child. */
export async function AnnouncementsPager({ page, total, pageSize, href }: { page: number; total: number; pageSize: number; href: (page: number) => string }) {
  const t = await getServerT();
  const pages = pageCount(total, pageSize);
  if (pages <= 1 && page <= 1) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
      {page > 1 ? (
        <Link href={href(Math.min(page - 1, pages))} className={buttonVariants({ variant: "outline" })}>
          {t("pp.newer")}
        </Link>
      ) : (
        <span />
      )}
      <span>{t("pp.pageOf", { page: String(page), pages: String(pages) })}</span>
      {page < pages ? (
        <Link href={href(page + 1)} className={buttonVariants({ variant: "outline" })}>
          {t("pp.older")}
        </Link>
      ) : (
        <span />
      )}
    </div>
  );
}

/** Loading placeholder shaped like the list, so the page does not jump. */
export async function AnnouncementsSkeleton() {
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
