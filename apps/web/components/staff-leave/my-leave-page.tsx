import Link from "next/link";
import { LEAVE_TONE, leaveDays } from "@/components/roll-call/leave-bits";
import { PageHeader } from "@/components/school/bits";
import { LoadProblem } from "@/components/school/server-bits";
import { MyLeaveForm, MyWithdraw } from "@/components/staff-leave/my-leave-forms";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { formatDateTime } from "@/lib/format";
import { getServerLocale, getServerT } from "@/lib/i18n-server";
import { pageCount } from "@/lib/parent/views";
import { scall, signal } from "@/lib/school/api";
import { cn } from "@/lib/utils";

const PAGE_SIZE = 20;

/** One's own staff leave requests (`base` = the area this login came from). The API needs a linked staff record. */
export async function MyLeavePage({ base, page }: { base: "/teacher/my-leave" | "/admin/my-leave"; page: number }) {
  const t = await getServerT();
  const locale = await getServerLocale();
  const result = await scall((c) =>
    c.GET("/api/v1/attendance/staff/my-leave-requests", {
      params: { query: { page, page_size: PAGE_SIZE } },
      cache: "no-store",
      signal: signal(),
    }),
  );
  const header = (
    <PageHeader
      title={t("slv.title")}
      back={base === "/teacher/my-leave" ? { href: "/teacher", label: t("slv.backTeacher") } : { href: "/home", label: t("slv.backHome") }}
    />
  );
  const shell = "flex max-w-md flex-col gap-4 [overflow-wrap:anywhere]";
  if (result.kind === "forbidden") {
    return (
      <div className={shell}>
        {header}
        <Card role="alert">
          <CardDescription>{t("slv.notLinked")}</CardDescription>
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
  const pages = pageCount(data.total, data.page_size);
  const to = (next: number) => (next > 1 ? `${base}?page=${next}` : base);

  return (
    <div className={shell}>
      {header}
      {data.can_request && data.earliest && data.latest ? (
        <MyLeaveForm earliest={data.earliest} latest={data.latest} maxDays={data.max_days} />
      ) : (
        <Card>
          <CardDescription>{t("slv.err.cannot")}</CardDescription>
        </Card>
      )}

      <h2 className="text-lg font-semibold">{t("lv.requests")}</h2>
      {data.items.length === 0 ? (
        <Card>
          <CardDescription>{t("lv.none")}</CardDescription>
        </Card>
      ) : (
        <ul className="flex flex-col gap-3">
          {data.items.map((r) => (
            <li key={r.id}>
              <Card className="flex flex-col gap-2" data-testid="staff-leave-item">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <CardTitle className="text-base">{leaveDays(t, locale, r)}</CardTitle>
                  <span className={cn("rounded-full px-2.5 py-1 text-sm font-semibold", LEAVE_TONE[r.status])}>{t(`lv.status.${r.status}`)}</span>
                </div>
                <p className="whitespace-pre-wrap text-sm">
                  <bdi>{r.reason}</bdi>
                </p>
                {r.note ? (
                  <p className="whitespace-pre-wrap rounded-md bg-muted px-3 py-2 text-sm">
                    <span className="font-semibold">{t("lv.note")}: </span>
                    <bdi>{r.note}</bdi>
                  </p>
                ) : null}
                <p className="text-xs text-muted-foreground">
                  {t("lv.askedOn", { date: formatDateTime(r.asked_at, locale) })}
                  {r.decided_at ? ` · ${t("lv.answeredOn", { date: formatDateTime(r.decided_at, locale) })}` : ""}
                </p>
                {/* Always mounted, so a refusal stays visible after the list refreshes. */}
                <MyWithdraw requestId={r.id} allowed={r.can_withdraw} approved={r.status === "approved"} />
              </Card>
            </li>
          ))}
        </ul>
      )}
      {pages > 1 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          {page > 1 ? (
            <Link href={to(page - 1)} className={buttonVariants({ variant: "outline" })}>
              {t("pp.newer")}
            </Link>
          ) : null}
          <span>{t("pp.pageOf", { page: String(page), pages: String(pages) })}</span>
          {page < pages ? (
            <Link href={to(page + 1)} className={buttonVariants({ variant: "outline" })}>
              {t("pp.older")}
            </Link>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
