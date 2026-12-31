import Link from "next/link";
import { notFound } from "next/navigation";
import { AnnouncementCard, AnnouncementRow, AnnouncementsEmpty, AnnouncementsPager } from "@/components/announcements/bits";
import { AnnouncementForm, DeleteAnnouncement } from "@/components/announcements/form";
import { PageHeader } from "@/components/school/bits";
import { LoadProblem, NoAccess } from "@/components/school/server-bits";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardDescription } from "@/components/ui/card";
import { requireUser } from "@/lib/auth/api";
import { loadPickers, roleNames } from "@/lib/announcements/pickers";
import type { AudienceType } from "@/lib/announcements/rules";
import { formatDateTime } from "@/lib/format";
import { getServerLocale, getServerT } from "@/lib/i18n-server";
import { pageParam } from "@/lib/parent/views";
import { scall, signal } from "@/lib/school/api";
import { branchChoices, can } from "@/lib/school/permissions";
import { cn } from "@/lib/utils";

const PAGE_SIZE = 20;
const PATH = "/admin/announcements";
const FILTERS: (AudienceType | undefined)[] = [undefined, "all", "class", "section", "role"];

/** Office list: every announcement this login may see, scheduled ones marked. */
export async function OfficeAnnouncementsPage({ audience, branch, page }: { audience?: string; branch?: string; page?: string }) {
  const t = await getServerT();
  const me = await requireUser(PATH);
  if (!can(me.permissions, "announcements.view")) return <NoAccess />;
  const manage = can(me.permissions, "announcements.manage");
  const filter = FILTERS.find((f) => f === audience);
  const number = pageParam(page);
  const branchId = branch && /^[0-9a-f-]{36}$/i.test(branch) ? branch : undefined;
  const [result, pickers, branches] = await Promise.all([
    scall((c) =>
      c.GET("/api/v1/announcements", {
        params: { query: { page: number, page_size: PAGE_SIZE, audience_type: filter, branch_id: branchId } },
        cache: "no-store",
        signal: signal(),
      }),
    ),
    loadPickers(me),
    can(me.permissions, "branches.view") ? scall((c) => c.GET("/api/v1/branches", { cache: "no-store", signal: signal() })) : null,
  ]);
  const header = (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <PageHeader title={t("ann.title")} description={t("ann.office.desc")} />
      {manage ? (
        <Link href={`${PATH}/new`} className={buttonVariants()}>
          {t("ann.new")}
        </Link>
      ) : null}
    </div>
  );
  if (result.kind !== "ok") {
    return (
      <div className="flex w-full flex-col gap-3">
        {header}
        <LoadProblem result={result} />
      </div>
    );
  }
  const names = roleNames(pickers);
  const branchList =
    branches?.kind === "ok" ? branchChoices(me.allowed_branch_ids, branches.data.filter((b) => b.is_active)) : [];
  const to = (next: { audience?: AudienceType; branch?: string; page?: number }) => {
    const q = new URLSearchParams();
    if (next.audience) q.set("audience", next.audience);
    if (next.branch) q.set("branch", next.branch);
    if (next.page && next.page > 1) q.set("page", String(next.page));
    return q.size ? `${PATH}?${q}` : PATH;
  };

  return (
    <div className="flex w-full flex-col gap-3 [overflow-wrap:anywhere]">
      {header}
      <nav aria-label={t("ann.filter")} className="flex flex-wrap gap-2">
        {FILTERS.map((f) => (
          <Link
            key={f ?? "all-types"}
            href={to({ audience: f, branch: branchId })}
            aria-current={f === filter ? "true" : undefined}
            className={cn(buttonVariants({ variant: f === filter ? "default" : "outline" }), "rounded-full")}
          >
            {f ? t(`ann.filter.${f}`) : t("lv.school.all")}
          </Link>
        ))}
        <Link href="/admin/my-announcements" className={cn(buttonVariants({ variant: "ghost" }), "rounded-full underline")}>
          {t("ann.forMe")}
        </Link>
      </nav>
      {branchList.length > 1 ? (
        <nav aria-label={t("ann.branchFilter")} className="flex flex-wrap gap-2">
          <Link
            href={to({ audience: filter })}
            aria-current={!branchId ? "true" : undefined}
            className={cn(buttonVariants({ variant: !branchId ? "default" : "outline" }), "rounded-full")}
          >
            {t("ann.branchAll")}
          </Link>
          {branchList.map((b) => (
            <Link
              key={b.id}
              href={to({ audience: filter, branch: b.id })}
              aria-current={branchId === b.id ? "true" : undefined}
              className={cn(buttonVariants({ variant: branchId === b.id ? "default" : "outline" }), "rounded-full")}
            >
              <bdi>{b.name}</bdi>
            </Link>
          ))}
        </nav>
      ) : null}
      {!manage ? (
        <Card>
          <CardDescription>{t("ann.viewOnly")}</CardDescription>
        </Card>
      ) : null}
      {result.data.items.length === 0 ? (
        <AnnouncementsEmpty />
      ) : (
        <ul className="flex flex-col gap-3">
          {result.data.items.map((item) => (
            <li key={item.id}>
              <AnnouncementRow item={item} roleNames={names} />
            </li>
          ))}
        </ul>
      )}
      <AnnouncementsPager
        page={number}
        total={result.data.total}
        pageSize={result.data.page_size}
        href={(p) => to({ audience: filter, branch: branchId, page: p })}
      />
    </div>
  );
}

/** New announcement (manage only; the API refuses anyone else). */
export async function NewAnnouncementPage() {
  const t = await getServerT();
  const me = await requireUser(`${PATH}/new`);
  if (!can(me.permissions, "announcements.manage")) return <NoAccess />;
  const pickers = await loadPickers(me);
  return (
    <div className="flex w-full flex-col gap-3 [overflow-wrap:anywhere]">
      <PageHeader title={t("ann.new")} back={{ href: PATH, label: t("ann.form.back") }} />
      <AnnouncementForm pickers={pickers} />
    </div>
  );
}

/** One announcement: read it, and with manage change or delete it. */
export async function AnnouncementDetailPage({ id }: { id: string }) {
  const t = await getServerT();
  const locale = await getServerLocale();
  const me = await requireUser(`${PATH}/${id}`);
  if (!can(me.permissions, "announcements.view")) return <NoAccess />;
  const [result, pickers] = await Promise.all([
    scall((c) =>
      c.GET("/api/v1/announcements/{announcement_id}", { params: { path: { announcement_id: id } }, cache: "no-store", signal: signal() }),
    ),
    loadPickers(me),
  ]);
  if (result.kind === "not_found") notFound();
  const header = <PageHeader title={t("ann.title")} back={{ href: PATH, label: t("ann.form.back") }} />;
  if (result.kind !== "ok") {
    return (
      <div className="flex w-full flex-col gap-3">
        {header}
        <LoadProblem result={result} />
      </div>
    );
  }
  const item = result.data;
  const manage = can(me.permissions, "announcements.manage");
  // A branch-scoped manager can read a whole-school notice but never change it (the API 404s).
  const locked = item.branch_id === null && me.allowed_branch_ids !== null;
  return (
    <div className="flex w-full flex-col gap-4 [overflow-wrap:anywhere]">
      {header}
      <AnnouncementCard item={item} roleNames={roleNames(pickers)} />
      <p className="text-xs text-muted-foreground">
        {t("ann.detail.created", { date: formatDateTime(item.created_at, locale) })} ·{" "}
        {t("ann.detail.updated", { date: formatDateTime(item.updated_at, locale) })}
      </p>
      {manage && locked ? (
        <Card role="note">
          <CardDescription>{t("ann.schoolWideLocked")}</CardDescription>
        </Card>
      ) : null}
      {manage && !locked ? (
        <>
          <h2 className="text-lg font-semibold">{t("ann.form.editTitle")}</h2>
          {/* No key: remounting after a save would wipe the "Saved." note and typed values. */}
          <AnnouncementForm pickers={pickers} initial={item} />
          <DeleteAnnouncement id={item.id} />
        </>
      ) : null}
    </div>
  );
}
