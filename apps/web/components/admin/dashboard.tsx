"use client";

import { useT } from "@/components/locale-provider";
import Link from "next/link";
import type { ReactNode } from "react";
import { useSchoolStore } from "@/components/admin/school-store";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { defaulters, monthSummary } from "@/lib/fees";
import { formatCount } from "@/lib/format";
import { formatRupees } from "@/lib/money";
import { fullName, sectionLabel } from "@/lib/school";
import { cn } from "@/lib/utils";

// Inline stroke icons (no icon library in this app), matching the shell nav set.
const ICONS: Record<string, ReactNode> = {
  students: (
    <>
      <path d="m12 4 10 4.5L12 13 2 8.5z" />
      <path d="M6 10.8V16c0 1.7 2.7 3 6 3s6-1.3 6-3v-5.2M22 8.5V15" />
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
  collected: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="m8.5 12.5 2.5 2.5 4.5-5" />
    </>
  ),
  outstanding: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  register: (
    <>
      <circle cx="10" cy="8" r="3.5" />
      <path d="M4 20c.8-3.2 3-5 6-5s5.2 1.8 6 5M18.5 5v6M15.5 8h6" />
    </>
  ),
  collect: (
    <>
      <rect x="2.5" y="6" width="19" height="13" rx="2" />
      <path d="M16.5 12.5h.01M2.5 10h19" />
    </>
  ),
  generate: (
    <>
      <path d="M6 3.5h9L19 7.5V20a.5.5 0 0 1-.5.5h-12A.5.5 0 0 1 6 20z" />
      <path d="M14.5 3.5v4.5H19M9 13h6M9 16.5h4" />
    </>
  ),
};

function IconChip({ name, tone = "primary" }: { name: string; tone?: "primary" | "success" | "warning" }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex size-10 shrink-0 items-center justify-center rounded-xl ring-1 ring-inset",
        tone === "primary" && "bg-[linear-gradient(135deg,color-mix(in_srgb,var(--gradient)_24%,var(--card)),color-mix(in_srgb,var(--primary)_12%,var(--card)))] text-primary ring-primary/20",
        tone === "success" && "bg-success text-success-foreground ring-black/5",
        tone === "warning" && "bg-warning text-warning-foreground ring-black/5",
      )}
    >
      <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        {ICONS[name]}
      </svg>
    </span>
  );
}

/** Admin / accountant home. Each block shows only when its module is on; the accountant sees the fee parts. */
export function AdminDashboard() {
  const t = useT();
  const { data, role, modules } = useSchoolStore();
  const isAdmin = role === "admin";
  const showStudents = isAdmin && modules.includes("students");
  const showAttendance = isAdmin && modules.includes("attendance");
  const showFees = modules.includes("fees");
  const period = data.today.slice(0, 7);
  const fees = showFees ? monthSummary(data, period) : null;
  const late = showFees ? defaulters(data, data.today).slice(0, 5) : [];
  const activeStudents = data.students.filter((s) => s.status === "active").length;
  const { present, total } = data.attendance_today;
  const attendancePercent = total > 0 ? Math.round((present / total) * 100) : 0;
  const collectedPercent = fees && fees.billed > 0 ? Math.min(100, Math.round((fees.collected / fees.billed) * 100)) : null;

  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-[22px] font-bold leading-tight tracking-tight">{t("nav.dashboard")}</h1>

      {/* 2-up phone (last card full width, no orphan), 3-up tablet, 5-up desktop. */}
      <div className="grid grid-cols-2 gap-3 md:[grid-template-columns:repeat(auto-fit,minmax(200px,1fr))] [&>*:last-child]:col-span-2 md:[&>*:last-child]:col-span-1">
        {showStudents ? <Kpi icon="students" label={t("dash.students")} value={formatCount(activeStudents)} hint={t("dash.active")} /> : null}
        {showAttendance ? (
          <Kpi
            icon="attendance"
            label={t("dash.attendanceToday")}
            value={`${attendancePercent}%`}
            hint={t("dash.presentOf", { present: String(present), total: String(total) })}
            progress={attendancePercent}
          />
        ) : null}
        {fees ? (
          <>
            <Kpi icon="fees" label={t("dash.billed")} value={formatRupees(fees.billed)} />
            <Kpi
              icon="collected"
              tone="success"
              label={t("dash.collected")}
              value={formatRupees(fees.collected)}
              hint={collectedPercent !== null ? t("dash.collectionProgress", { percent: String(collectedPercent) }) : undefined}
              progress={collectedPercent ?? undefined}
            />
            <Kpi icon="outstanding" tone="warning" label={t("dash.outstanding")} value={formatRupees(fees.outstanding)} />
          </>
        ) : null}
      </div>

      <div className="grid items-start gap-4 md:grid-cols-2">
        {showFees ? (
          <Card className="p-4 md:p-5">
            <CardTitle className="text-base">{t("dash.defaulters")}</CardTitle>
            <CardDescription>{t("dash.defaultersHint")}</CardDescription>
            {late.length === 0 ? (
              <p className="mt-3 rounded-xl bg-success px-3 py-2.5 text-sm font-medium text-success-foreground">{t("dash.noDefaulters")}</p>
            ) : (
              <ul className="mt-2 divide-y">
                {late.map((d) => {
                  const student = data.students.find((s) => s.id === d.student_id)!;
                  const name = fullName(student);
                  const initials = name
                    .split(/\s+/)
                    .filter(Boolean)
                    .slice(0, 2)
                    .map((part) => part[0]?.toUpperCase())
                    .join("");
                  const row = (
                    <>
                      <span
                        aria-hidden="true"
                        className="flex size-10 shrink-0 items-center justify-center rounded-full bg-warning text-[13px] font-bold text-warning-foreground ring-1 ring-inset ring-black/5"
                      >
                        {initials}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-semibold">{name}</span>
                        <span className="block text-xs text-muted-foreground">
                          {student.admission_no} · {sectionLabel(data, student.section_id)}
                        </span>
                      </span>
                      <span className="shrink-0 font-bold tabular-nums">{formatRupees(d.overdue_minor)}</span>
                    </>
                  );
                  return (
                    <li key={d.student_id}>
                      {modules.includes("students") ? (
                        <Link
                          href={`/admin/students/${student.id}`}
                          className="-mx-2 flex min-h-11 cursor-pointer items-center gap-3 rounded-xl px-2 py-2 transition-colors duration-150 hover:bg-muted/70"
                        >
                          {row}
                        </Link>
                      ) : (
                        <div className="flex min-h-11 items-center gap-3 py-2">{row}</div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        ) : null}

        <Card className="p-4 md:p-5">
          <CardTitle className="text-base">{t("dash.quickLinks")}</CardTitle>
          <CardDescription>{t("dash.quickLinksHint")}</CardDescription>
          <nav aria-label={t("dash.quickLinks")} className="mt-3 flex flex-col gap-2">
            {modules.includes("students") ? <QuickTile href="/admin/students/new" icon="register" label={t("students.register")} /> : null}
            {showFees ? (
              <>
                <QuickTile href="/admin/fees/collect" icon="collect" label={t("fees.collect")} />
                <QuickTile href="/admin/fees/generate" icon="generate" label={t("fees.generate")} />
              </>
            ) : null}
          </nav>
        </Card>
      </div>
    </div>
  );
}

function QuickTile({ href, icon, label }: { href: string; icon: string; label: string }) {
  return (
    <Link
      href={href}
      className="card-hover group flex min-h-14 cursor-pointer items-center gap-3 rounded-2xl border bg-card px-3 py-2.5 font-semibold shadow-[var(--shadow-card)] hover:bg-muted/40"
    >
      <IconChip name={icon} />
      <span className="min-w-0 flex-1 break-words">{label}</span>
      <span aria-hidden="true" className="shrink-0 text-muted-foreground transition-transform duration-150 group-hover:translate-x-0.5 rtl:-scale-x-100">
        →
      </span>
    </Link>
  );
}

function Kpi({
  icon,
  tone,
  label,
  value,
  hint,
  progress,
}: {
  icon: string;
  tone?: "primary" | "success" | "warning";
  label: string;
  value: string;
  hint?: string;
  progress?: number;
}) {
  return (
    <Card className="relative overflow-hidden p-4 md:p-5">
      <span aria-hidden="true" className="absolute inset-x-0 top-0 h-1 bg-primary bg-[image:var(--primary-gradient)]" />
      <div className="flex items-start justify-between gap-2">
        <p className="min-w-0 text-[11px] font-semibold uppercase leading-snug tracking-wide text-muted-foreground sm:text-xs">{label}</p>
        <IconChip name={icon} tone={tone} />
      </div>
      <p className="mt-1 break-words text-2xl font-bold leading-none tracking-tight tabular-nums md:text-[28px]">{value}</p>
      {hint ? <p className="mt-1.5 text-xs text-muted-foreground">{hint}</p> : null}
      {progress !== undefined ? (
        <div aria-hidden="true" className="mt-3 h-2 overflow-hidden rounded-full bg-muted shadow-[inset_0_1px_2px_color-mix(in_srgb,var(--primary)_14%,transparent)]">
          <div
            className="h-full rounded-full bg-primary bg-[image:var(--primary-gradient)] transition-[width] duration-500"
            style={{ width: `${Math.min(100, Math.max(0, progress))}%` }}
          />
        </div>
      ) : null}
    </Card>
  );
}
