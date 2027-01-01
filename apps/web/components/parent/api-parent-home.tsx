import Link from "next/link";
import { ParentAnnouncementsCard } from "@/components/announcements/parent";
import { ParentDiaryCard } from "@/components/diary/parent";
import { ParentTimetableCard } from "@/components/timetable/parent";
import { ParentExamsCard } from "@/components/exams/parent";
import { ParentAlerts } from "@/components/parent/api-alerts";
import { ParentInstallCard } from "@/components/parent/pwa";
import { ChildSwitch, PartFailed, childName, loadChild } from "@/components/parent/api-shared";
import { MARK_TONE } from "@/components/parent/attendance-tones";
import { Pill } from "@/components/school/bits";
import { TaskTiles } from "@/components/task-tiles";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";
import { formatDate } from "@/lib/format";
import { getServerLocale, getServerT } from "@/lib/i18n-server";
import { announcementsEnabled } from "@/lib/announcements/flags";
import { diaryEnabled } from "@/lib/diary/flags";
import { timetableEnabled } from "@/lib/timetable/flags";
import { examsEnabled } from "@/lib/exams/flags";
import { parentPwaEnabled } from "@/lib/parent/pwa-flags";
import { parentChatEnabled } from "@/lib/chat/flags";
import { parentTasks } from "@/lib/home/tasks";
import { leaveEnabled } from "@/lib/leave/flags";
import { onlineFeesEnabled } from "@/lib/online-fees/flags";
import { formatRupees } from "@/lib/money";
import { PARENT_GRID } from "@/lib/parent/shell";
import { getFees, getToday, type Child } from "@/lib/parent/data";
import { enabledModules, getCurrentTenant } from "@/lib/tenant";
import { cn } from "@/lib/utils";

export async function ApiParentHomePage({ childId }: { childId: string | undefined }) {
  const t = await getServerT();
  const { stop, child, items } = await loadChild("/parent", childId);
  if (!child) return stop;
  const school = await getCurrentTenant();
  const modules = enabledModules(school);
  return (
    <div className={cn(PARENT_GRID, "md:gap-6")}>
      <h1 className="sr-only">{t("pp.home")}</h1>
      <ChildSwitch items={items} current={child.id} path="/parent" className="lg:col-span-2" />
      {/* Identity only (name/class/status): who this screen is about, so a
          multi-child parent never acts on the wrong child. The admission
          number/campus reference facts sit below the daily cards. */}
      <ChildCard child={child} />
      {modules.includes("attendance") ? <TodayCard child={child} /> : null}
      {modules.includes("fees") ? <FeesCard child={child} /> : null}
      {/* Plain-verb actions a parent came to do; each tile gated by the same
          flag/module checks its page enforces (lib/home/tasks.ts). Today's
          status and fees due above stay first — they are the daily answers. */}
      <TaskTiles
        className="lg:col-span-2"
        tasks={parentTasks(
          {
            messageTeacher: parentChatEnabled(school),
            payFees: onlineFeesEnabled(school),
            applyLeave: leaveEnabled(school) && modules.includes("attendance") && child.status === "active",
          },
          child.id,
        )}
      />
      {announcementsEnabled(school) ? <ParentAnnouncementsCard childId={child.id} /> : null}
      {diaryEnabled(school) ? <ParentDiaryCard childId={child.id} /> : null}
      {timetableEnabled(school) ? <ParentTimetableCard childId={child.id} /> : null}
      {examsEnabled(school) ? <ParentExamsCard childId={child.id} /> : null}
      {/* Reference facts a parent rarely needs (admission number, campus):
          after today/fees/actions/notices/diary, quieter than a card. */}
      <ChildDetails child={child} />
      {parentPwaEnabled(school) ? <ParentInstallCard slug={school.tenant.slug} schoolName={school.tenant.name} /> : null}
      <ParentAlerts home />
    </div>
  );
}

async function ChildCard({ child }: { child: Child }) {
  const t = await getServerT();
  const klass = child.class_name ? t("pp.class", { class: child.class_name, section: child.section_name ?? "" }) : null;
  return (
    <Card className="flex flex-col gap-3 lg:col-span-2" data-testid="child-card">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <CardTitle>
          <bdi>{childName(child)}</bdi>
        </CardTitle>
        {child.status === "active" ? null : <Pill tone="warn">{t(`acd.status.${child.status}`)}</Pill>}
      </div>
      <p className="text-body font-medium text-muted-foreground">{klass ?? t("pp.noClass")}</p>
      {child.status === "active" ? null : <p className="text-sm text-muted-foreground">{t(`pp.status.${child.status}`)}</p>}
    </Card>
  );
}

async function ChildDetails({ child }: { child: Child }) {
  const t = await getServerT();
  return (
    <section data-testid="child-details" className="px-1 lg:col-span-2">
      <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-muted-foreground">
        <div className="flex gap-2">
          <dt className="font-medium">{t("pp.admissionNo")}</dt>
          <dd>{child.admission_no}</dd>
        </div>
        <div className="flex gap-2">
          <dt className="font-medium">{t("pp.campus")}</dt>
          <dd>
            <bdi>{child.branch_name}</bdi>
          </dd>
        </div>
      </dl>
    </section>
  );
}

async function TodayCard({ child }: { child: Child }) {
  const t = await getServerT();
  const locale = await getServerLocale();
  // A child who is not attending is never "not marked yet": only the history link.
  const today = child.status === "active" ? await getToday(child.id) : null;
  return (
    <Card className="flex flex-col gap-3" data-testid="today-card">
      <CardTitle>{t(today ? "pp.today" : "pp.att.title")}</CardTitle>
      {today === null ? null : today.kind !== "ok" ? (
        <PartFailed />
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-body text-muted-foreground">{formatDate(today.data.date, locale)}</p>
          {today.data.status ? (
            <span className={cn("rounded-full px-3 py-1 text-title font-semibold", MARK_TONE[today.data.status])}>{t(`rc.status.${today.data.status}`)}</span>
          ) : (
            <p className="text-base font-medium">{t("parent.notMarkedYet")}</p>
          )}
        </div>
      )}
      <Link href={`/parent/attendance?child=${child.id}`} className={cn(buttonVariants({ variant: "outline" }), "mt-auto")}>
        {t("pp.history")}
      </Link>
    </Card>
  );
}

async function FeesCard({ child }: { child: Child }) {
  const t = await getServerT();
  const fees = await getFees(child.id);
  return (
    <Card className="flex flex-col gap-3" data-testid="fees-card">
      <CardTitle>{t("pp.fees")}</CardTitle>
      {fees.kind !== "ok" ? <PartFailed /> : <DueSummary fees={fees.data} />}
      <Link href={`/parent/fees?child=${child.id}`} className={cn(buttonVariants({ variant: "outline" }), "mt-auto")}>
        {t("pp.seeFees")}
      </Link>
    </Card>
  );
}

export async function DueSummary({ fees }: { fees: { due_minor: number; overdue_minor: number; next_due_date: string | null } }) {
  const t = await getServerT();
  const locale = await getServerLocale();
  if (fees.due_minor <= 0) return <p className="text-base font-medium">{t("pp.nothingDue")}</p>;
  return (
    <div className="flex flex-col gap-2">
      <div>
        <p className="text-caption font-semibold uppercase tracking-wide text-muted-foreground">{t("pp.due")}</p>
        <p className="text-kpi font-bold tabular-nums tracking-tight" data-testid="due-amount">
          {formatRupees(fees.due_minor)}
        </p>
        <p className="text-caption text-muted-foreground">{t("pp.dueHint")}</p>
      </div>
      {fees.overdue_minor > 0 ? (
        <p className="rounded-md bg-danger px-3 py-2 text-sm font-semibold text-danger-foreground">{t("pp.overdue", { amount: formatRupees(fees.overdue_minor) })}</p>
      ) : null}
      {fees.next_due_date ? <p className="text-sm font-medium">{t("pp.nextDue", { date: formatDate(fees.next_due_date, locale) })}</p> : null}
    </div>
  );
}
