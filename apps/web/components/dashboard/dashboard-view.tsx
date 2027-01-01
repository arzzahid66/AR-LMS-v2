"use client";

import { useLocale, useT } from "@/components/locale-provider";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import {
  attendanceSegments,
  collectionShare,
  hasVisibleBlock,
  percentOf,
  type AttendanceSegmentKey,
  type DashboardAttendance,
  type DashboardFees,
  type DashboardSummary,
  type SetupStep,
} from "@/lib/dashboard/summary";
import { formatCount, formatDate, formatLongDate, formatMonth } from "@/lib/format";
import type { DashboardTask } from "@/lib/dashboard/tasks";
import { type Translate } from "@/lib/i18n";
import { formatRupees } from "@/lib/money";
import { cn } from "@/lib/utils";

/** The real admin dashboard (M5): today's school at a glance. Only non-null blocks
 *  render — a hidden block leaves no placeholder. Colours are branding/status tokens
 *  only, so every school's dashboard wears its own colours. */
export function DashboardView({ summary, canCollect, setupSteps: steps = [], tasks = [] }: { summary: DashboardSummary; canCollect: boolean; setupSteps?: SetupStep[]; tasks?: DashboardTask[] }) {
  const t = useT();
  const locale = useLocale() ?? "en";
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);
  const { people, attendance_today: attendance, fees } = summary;
  const peopleCards = [
    people?.students_active != null
      ? { testId: "dash-students", href: "/admin/students", label: t("dash.students"), value: people.students_active, icon: "students" }
      : null,
    people?.staff_active != null
      ? { testId: "dash-staff", href: "/admin/staff", label: t("nav.staff"), value: people.staff_active, icon: "staff" }
      : null,
  ].filter((card) => card !== null);
  const wideCards = [attendance !== null, fees !== null].filter(Boolean).length;

  return (
    <div className="flex min-w-0 flex-col gap-4 md:gap-6" data-testid="admin-dashboard">
      <header className="relative overflow-hidden rounded-2xl border bg-[linear-gradient(135deg,color-mix(in_srgb,var(--gradient)_14%,var(--card)),color-mix(in_srgb,var(--primary)_6%,var(--card))_65%)] p-4 ambient-surface md:p-6">
        <span aria-hidden="true" className="absolute inset-x-0 top-0 h-1 bg-primary bg-[image:var(--primary-gradient)]" />
        <h1 ref={heading} tabIndex={-1} className="break-words text-heading font-bold tracking-tight outline-none">
          {t("nav.dashboard")}
        </h1>
        <p className="mt-1 text-body text-muted-foreground">{formatLongDate(summary.today, locale)}</p>
        {summary.current_session ? (
          <p className="mt-3 inline-flex max-w-full flex-wrap items-center gap-x-2 gap-y-1 glass-float rounded-2xl border px-3 py-2 text-body sm:rounded-full">
            <span className="min-w-0 break-words font-medium">
              {t("dash.session")} <bdi>{summary.current_session.name}</bdi>
            </span>
            <span className="text-muted-foreground">
              {formatDate(summary.current_session.starts_on, locale)} – {formatDate(summary.current_session.ends_on, locale)}
            </span>
          </p>
        ) : (
          <p className="mt-3 text-body text-muted-foreground">{t("dash.noSession")}</p>
        )}
      </header>

      {steps.length > 0 ? (
        <Card className="flex min-w-0 flex-col gap-2 rounded-2xl" data-testid="dash-setup">
          <CardTitle className="text-base">{t("dash.setup.title")}</CardTitle>
          <CardDescription>{t("dash.setup.desc")}</CardDescription>
          <div
            aria-hidden="true"
            className="h-2 overflow-hidden rounded-full bg-muted shadow-[inset_0_1px_2px_color-mix(in_srgb,var(--primary)_14%,transparent)]"
          >
            <div
              className="h-full rounded-full bg-primary bg-[image:var(--primary-gradient)] transition-[width] duration-500"
              style={{ width: `${steps.length ? (steps.filter((step) => step.done).length / steps.length) * 100 : 0}%` }}
            />
          </div>
          <ol className="flex flex-col gap-1">
            {steps.map((step) => (
              <li key={step.key}>
                <Link
                  href={step.href}
                  className="flex min-h-11 cursor-pointer items-center gap-3 rounded-xl px-2 text-sm transition-colors duration-150 hover:bg-muted/70"
                  aria-label={`${t(`dash.setup.${step.key}`)}: ${t(step.done ? "dash.setup.done" : "dash.setup.todo")}`}
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      "flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-bold shadow-sm",
                      step.done ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground/50 text-transparent",
                    )}
                  >
                    ✓
                  </span>
                  <span className={cn("min-w-0 flex-1 break-words", step.done && "text-muted-foreground line-through")}>{t(`dash.setup.${step.key}`)}</span>
                  <span aria-hidden="true" className="text-muted-foreground">→</span>
                </Link>
              </li>
            ))}
          </ol>
        </Card>
      ) : null}

      {tasks.length > 0 ? (
        <section aria-label={t("dash.tasks.title")} data-testid="dash-tasks" className="flex flex-col gap-2">
          <h2 className="text-base font-bold tracking-tight">{t("dash.tasks.title")}</h2>
          <nav aria-label={t("dash.tasks.title")} className={cn("grid grid-cols-2 gap-2 md:grid-cols-3", tasks.length === 1 && "grid-cols-1 md:grid-cols-1")}>
            {tasks.map((task) => (
              <TaskLink key={task.key} href={task.href} icon={task.key} label={t(`dash.tasks.${task.key}`)} />
            ))}
          </nav>
        </section>
      ) : null}

      {!hasVisibleBlock(summary) ? (
        <Card>
          <CardTitle className="text-base">{t("dash.emptyTitle")}</CardTitle>
          <CardDescription>{t("dash.emptyBody")}</CardDescription>
        </Card>
      ) : (
        <>
          {peopleCards.length > 0 ? (
            <div className={cn("grid gap-3", peopleCards.length > 1 ? "grid-cols-2" : "grid-cols-1 sm:grid-cols-2")}>
              {peopleCards.map((card) => (
                <Link
                  key={card.testId}
                  href={card.href}
                  data-testid={card.testId}
                  className="card-hover group relative flex min-h-11 cursor-pointer flex-col gap-1 overflow-hidden rounded-2xl border bg-card p-4 text-card-foreground shadow-[var(--shadow-card)] hover:bg-muted/40 md:p-6"
                >
                  <span aria-hidden="true" className="absolute inset-x-0 top-0 h-1 bg-primary bg-[image:var(--primary-gradient)]" />
                  <span className="flex items-center justify-between gap-2">
                    <span className="min-w-0 flex-1 break-normal text-caption font-semibold uppercase text-muted-foreground [hyphens:none]">{card.label}</span>
                    <IconChip name={card.icon} />
                  </span>
                  <span className="min-w-0 break-words text-kpi font-bold tabular-nums tracking-tight">{formatCount(card.value)}</span>
                  <span className="text-body text-muted-foreground">{t("dash.active")}</span>
                </Link>
              ))}
            </div>
          ) : null}

          {wideCards > 0 ? (
            <div className={cn("grid items-start gap-4", wideCards > 1 && "md:grid-cols-2")}>
              {attendance ? <AttendanceCard t={t} attendance={attendance} /> : null}
              {fees ? <FeesCard t={t} fees={fees} canCollect={canCollect} /> : null}
            </div>
          ) : null}

        </>
      )}
    </div>
  );
}

/** Error-state retry: re-asks the server for this page instead of reusing the failed render. */
export function DashboardRetryButton() {
  const t = useT();
  const router = useRouter();
  return (
    <button type="button" onClick={() => router.refresh()} className={buttonVariants()}>
      {t("app.retry")}
    </button>
  );
}

function TaskLink({ href, icon, label }: { href: string; icon: string; label: string }) {
  return (
    <Link
      href={href}
      className="card-hover group flex min-h-14 cursor-pointer items-center gap-2 rounded-2xl border bg-card px-2.5 py-2 text-[15px] font-semibold leading-relaxed shadow-[var(--shadow-card)] hover:bg-muted/40 sm:px-3 sm:text-body"
    >
      <IconChip name={icon} />
      <span className="min-w-0 flex-1 break-normal [hyphens:none]">{label}</span>
      <span aria-hidden="true" className="hidden shrink-0 text-muted-foreground transition-transform sm:block duration-150 group-hover:translate-x-0.5 rtl:-scale-x-100">
        →
      </span>
    </Link>
  );
}

// Inline stroke icons (no icon library in this app), matching the shell nav set.
const ICONS: Record<string, ReactNode> = {
  students: (
    <>
      <path d="m12 4 10 4.5L12 13 2 8.5z" />
      <path d="M6 10.8V16c0 1.7 2.7 3 6 3s6-1.3 6-3v-5.2M22 8.5V15" />
    </>
  ),
  staff: (
    <>
      <rect x="3.5" y="7" width="17" height="13" rx="2" />
      <path d="M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2M3.5 13h17" />
    </>
  ),
  attendance: (
    <>
      <rect x="3.5" y="5" width="17" height="15.5" rx="2" />
      <path d="M3.5 9.5h17M8 3v4M16 3v4" />
      <path d="m9 15 2 2 4-4" />
    </>
  ),
  fees: (
    <>
      <path d="M6 3.5h12V20l-2-1.4L14 20l-2-1.4L10 20l-2-1.4L6 20z" />
      <path d="M9 8h6M9 11.5h6" />
    </>
  ),
  collectFees: (
    <>
      <path d="M6 3.5h12V20l-2-1.4L14 20l-2-1.4L10 20l-2-1.4L6 20z" />
      <path d="M9 8h6M9 11.5h6" />
    </>
  ),
  addStudent: (
    <>
      <circle cx="10" cy="8" r="3.5" />
      <path d="M4 20c0-3.3 2.7-5.5 6-5.5 1.4 0 2.7.4 3.7 1.1M18 14v6M15 17h6" />
    </>
  ),
  sendNotice: (
    <>
      <path d="m3 11 14-6v14L3 13z" />
      <path d="M7 13v5a2 2 0 0 0 4 0v-3.5M20 9a4 4 0 0 1 0 6" />
    </>
  ),
  writeDiary: (
    <>
      <path d="M5 4a2 2 0 0 1 2-2h13v18H7a2 2 0 0 0-2 2z" />
      <path d="M5 18a2 2 0 0 1 2-2h13M9 7h6" />
    </>
  ),
  leave: (
    <>
      <path d="M4 13h5l2 3h2l2-3h5v6a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z" />
      <path d="M4 13 6 4h12l2 9" />
    </>
  ),
};

function IconChip({ name }: { name: string }) {
  return (
    <span
      aria-hidden="true"
      className="flex size-9 shrink-0 items-center justify-center rounded-xl sm:size-10 bg-[linear-gradient(135deg,color-mix(in_srgb,var(--gradient)_24%,var(--card)),color-mix(in_srgb,var(--primary)_12%,var(--card)))] text-primary ring-1 ring-inset ring-primary/20"
    >
      <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        {ICONS[name]}
      </svg>
    </span>
  );
}

const SEGMENT_STYLE: Record<AttendanceSegmentKey, { className: string; style?: CSSProperties }> = {
  present: { className: "bg-primary" },
  late: { className: "bg-warning-foreground" },
  half_day: { className: "bg-primary/45" },
  leave: { className: "bg-muted-foreground/60" },
  absent: { className: "bg-danger-foreground" },
  // Hatched, so "not marked yet" can never be mistaken for a real status.
  unmarked: {
    className: "bg-muted",
    style: { backgroundImage: "repeating-linear-gradient(45deg, var(--muted-foreground) 0 2px, transparent 2px 7px)" },
  },
};

const SEGMENT_LABEL: Record<AttendanceSegmentKey, Parameters<Translate>[0]> = {
  present: "dash.present",
  late: "dash.late",
  half_day: "dash.halfDay",
  leave: "dash.leave",
  absent: "dash.absent",
  unmarked: "dash.unmarked",
};

function AttendanceCard({ t, attendance }: { t: Translate; attendance: DashboardAttendance }) {
  const presentPercent = percentOf(attendance.present, attendance.enrolled);
  return (
    <Card className="flex min-w-0 flex-col gap-3 rounded-2xl" data-testid="dash-attendance">
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <span className="flex min-w-0 items-center gap-2">
          <IconChip name="attendance" />
          <CardTitle className="text-base">{t("dash.attendanceToday")}</CardTitle>
        </span>
        <Link href="/admin/attendance" className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline">
          {t("dash.openAttendance")}
        </Link>
      </div>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        {presentPercent !== null ? <span className="text-kpi font-bold tabular-nums tracking-tight">{presentPercent}%</span> : null}
        <span className="text-sm text-muted-foreground">
          {t("dash.presentOf", { present: formatCount(attendance.present), total: formatCount(attendance.enrolled) })}
          {" · "}
          {t("dash.enrolled", { count: formatCount(attendance.enrolled) })}
        </span>
      </div>
      <div
        role="img"
        aria-label={t("dash.attendanceBar", {
          present: formatCount(attendance.present),
          absent: formatCount(attendance.absent),
          unmarked: formatCount(attendance.unmarked),
          total: formatCount(attendance.enrolled),
        })}
        className="flex h-3.5 w-full overflow-hidden rounded-full bg-muted shadow-[inset_0_1px_3px_color-mix(in_srgb,var(--primary)_18%,transparent)]"
      >
        {attendanceSegments(attendance)
          .filter((segment) => segment.share > 0)
          .map((segment) => (
            <span
              key={segment.key}
              className={SEGMENT_STYLE[segment.key].className}
              style={{ ...SEGMENT_STYLE[segment.key].style, width: `${segment.share * 100}%` }}
            />
          ))}
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-2 text-body">
        {attendanceSegments(attendance).map((segment) => (
          <li key={segment.key} className="inline-flex items-center gap-2">
            <span aria-hidden="true" className={cn("size-2.5 shrink-0 rounded-full", SEGMENT_STYLE[segment.key].className)} style={SEGMENT_STYLE[segment.key].style} />
            <span className="text-muted-foreground">{t(SEGMENT_LABEL[segment.key])}</span>
            <span className="font-semibold tabular-nums">{formatCount(segment.count)}</span>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3 text-sm">
        <span className="text-muted-foreground">
          {t("dash.sectionsMarked", { marked: formatCount(attendance.sections_marked), total: formatCount(attendance.sections_total) })}
        </span>
        {attendance.sections_unmarked > 0 ? (
          <span className="inline-flex items-center gap-2 rounded-full bg-warning px-3 py-1 font-medium text-warning-foreground">
            {t("dash.sectionsToMark")}: <span className="tabular-nums">{formatCount(attendance.sections_unmarked)}</span>
          </span>
        ) : attendance.sections_total > 0 ? (
          <span className="inline-flex items-center rounded-full bg-success px-3 py-1 font-medium text-success-foreground">{t("dash.allSectionsMarked")}</span>
        ) : null}
      </div>
    </Card>
  );
}

function FeesCard({ t, fees, canCollect }: { t: Translate; fees: DashboardFees; canCollect: boolean }) {
  const locale = useLocale() ?? "en";
  const share = collectionShare(fees);
  const collectedPercent = percentOf(fees.collected_minor, fees.billed_minor);
  const overdue = fees.overdue_minor > 0 || fees.defaulters_count > 0;
  return (
    <Card className="flex min-w-0 flex-col gap-3 rounded-2xl" data-testid="dash-fees">
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <span className="flex min-w-0 items-center gap-2">
          <IconChip name="fees" />
          <CardTitle className="text-base">{t("dash.feesMonth", { month: formatMonth(fees.period, locale) })}</CardTitle>
        </span>
        <Link href="/admin/fees/reports" className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline">
          {t("rep.title")}
        </Link>
      </div>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="min-w-0 break-words text-kpi font-bold tabular-nums tracking-tight">{formatRupees(fees.collected_minor)}</span>
        <span className="text-sm text-muted-foreground">
          {t("dash.collected")} · {t("dash.collectedHint")}
        </span>
      </div>
      {share !== null && collectedPercent !== null ? (
        <div
          role="progressbar"
          aria-label={t("dash.collectionProgress", { percent: String(collectedPercent) })}
          aria-valuemin={0}
          aria-valuemax={100}
          // Over-collection can pass 100% (the label stays truthful); the bar value may not.
          aria-valuenow={Math.min(100, Math.max(0, collectedPercent))}
          className="h-3.5 w-full overflow-hidden rounded-full bg-muted shadow-[inset_0_1px_3px_color-mix(in_srgb,var(--primary)_18%,transparent)]"
        >
          <div className="h-full rounded-full bg-primary bg-[image:var(--primary-gradient)] transition-[width] duration-500" style={{ width: `${share * 100}%` }} />
        </div>
      ) : null}
      <p className="min-w-0 break-words text-sm text-muted-foreground">
        {t("dash.billed")}: <span className="font-semibold tabular-nums text-foreground">{formatRupees(fees.billed_minor)}</span>
        {collectedPercent !== null ? <> · {t("dash.collectionProgress", { percent: String(collectedPercent) })}</> : null}
      </p>
      <div className="grid grid-cols-2 gap-3">
        <div className="min-w-0 rounded-xl border bg-muted/40 p-3">
          <p className="text-caption font-semibold uppercase tracking-wide text-muted-foreground">{t("dash.collectedToday")}</p>
          <p className="mt-1 break-words text-title font-bold tabular-nums">{formatRupees(fees.collected_today_minor)}</p>
          <p className="text-caption text-muted-foreground">{t("dash.collectedTodayHint")}</p>
        </div>
        <div className="min-w-0 rounded-xl border bg-muted/40 p-3">
          <p className="text-caption font-semibold uppercase tracking-wide text-muted-foreground">{t("dash.outstanding")}</p>
          <p className="mt-1 break-words text-title font-bold tabular-nums">{formatRupees(fees.outstanding_minor)}</p>
        </div>
      </div>
      {overdue ? (
        <Link
          href="/admin/fees/defaulters"
          className="flex min-h-11 cursor-pointer flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-xl bg-warning px-3 py-2 text-warning-foreground ring-1 ring-inset ring-black/5 transition-[filter] duration-150 hover:brightness-[0.98]"
        >
          <span className="min-w-0 break-words text-sm font-medium">
            {t("dash.overdueAmount")}: <span className="font-bold tabular-nums">{formatRupees(fees.overdue_minor)}</span>
          </span>
          <span className="min-w-0 break-words text-sm">
            {t("dash.defaultersCount")}: <span className="font-bold tabular-nums">{formatCount(fees.defaulters_count)}</span>
          </span>
        </Link>
      ) : (
        <p className="rounded-xl bg-success px-3 py-2 text-sm font-medium text-success-foreground">{t("dash.noDefaulters")}</p>
      )}
      <div className="flex flex-wrap gap-2">
        {canCollect ? (
          <Link href="/admin/fees/collect" className={cn(buttonVariants(), "min-h-11 flex-1 px-4")}>
            {t("fees.collect")}
          </Link>
        ) : null}
        <Link href="/admin/fees/defaulters" className={cn(buttonVariants({ variant: "outline" }), "min-h-11 flex-1 px-4")}>
          {t("fd.defaulters.title")}
        </Link>
      </div>
    </Card>
  );
}
