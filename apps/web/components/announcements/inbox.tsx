import Link from "next/link";
import { AnnouncementCard, AnnouncementsEmpty, AnnouncementsPager } from "@/components/announcements/bits";
import { PageHeader } from "@/components/school/bits";
import { LoadProblem } from "@/components/school/server-bits";
import { StaffAnnouncementAlertsHint } from "@/components/staff/api-alerts";
import { Card, CardDescription } from "@/components/ui/card";
import { groupByDay } from "@/lib/announcements/rules";
import { formatLongDate } from "@/lib/format";
import { getServerLocale, getServerT } from "@/lib/i18n-server";
import { scall, signal } from "@/lib/school/api";

const PAGE_SIZE = 20;

/**
 * A staff member's own inbox (`GET /announcements/mine`): published notices targeted
 * at them, grouped by day. No permission needed, only a linked active staff record —
 * an unlinked login gets a plain explanation instead of an error.
 */
export async function AnnouncementsInboxPage({ base, page }: { base: "/teacher/announcements" | "/admin/my-announcements"; page: number }) {
  const t = await getServerT();
  const locale = await getServerLocale();
  const result = await scall((c) =>
    c.GET("/api/v1/announcements/mine", { params: { query: { page, page_size: PAGE_SIZE } }, cache: "no-store", signal: signal() }),
  );
  const header = (
    <PageHeader
      title={t("ann.title")}
      description={t("ann.inbox.desc")}
      back={base === "/teacher/announcements" ? { href: "/teacher", label: t("slv.backTeacher") } : { href: "/home", label: t("slv.backHome") }}
    />
  );
  const shell = "flex w-full flex-col gap-4 [overflow-wrap:anywhere]";
  if (result.kind === "forbidden") {
    return (
      <div className={shell}>
        {header}
        <Card role="alert">
          <CardDescription>{t("ann.notLinked")}</CardDescription>
        </Card>
      </div>
    );
  }
  if (result.kind !== "ok") {
    return (
      <div className={shell}>
        {header}
        <LoadProblem result={result} />
      </div>
    );
  }
  const data = result.data;
  return (
    <div className={shell}>
      {header}
      <StaffAnnouncementAlertsHint base={base} />
      {data.items.length === 0 ? (
        <AnnouncementsEmpty />
      ) : (
        groupByDay(data.items).map((group) => (
          <section key={group.day} className="flex flex-col gap-3">
            <h2 className="text-sm font-semibold text-muted-foreground">{formatLongDate(group.day, locale)}</h2>
            <ul className="flex flex-col gap-3">
              {group.items.map((item) => (
                <li key={item.id}>
                  <AnnouncementCard item={item} />
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
      <AnnouncementsPager page={page} total={data.total} pageSize={data.page_size} href={(p) => (p > 1 ? `${base}?page=${p}` : base)} />
    </div>
  );
}

/**
 * The way to one's own inbox from the signed-in home. Hidden when this login has no
 * linked staff record (the API says so), like the my-leave link.
 */
export async function MyAnnouncementsLink({ href, className }: { href: string; className?: string }) {
  const t = await getServerT();
  const r = await scall((c) => c.GET("/api/v1/announcements/mine", { params: { query: { page_size: 1 } }, cache: "no-store", signal: signal() }));
  if (r.kind === "forbidden") return null;
  return (
    <Link href={href} className={className}>
      {t("ann.title")}
    </Link>
  );
}
