"use client";

import { useLocale, useT } from "@/components/locale-provider";
import { useEffect, useRef, type ReactNode } from "react";
import type { components } from "@fss/api-client";
import { Pill } from "@/components/school/bits";
import { Joined } from "@/components/students/bits";
import { StaffAvatar } from "@/components/students/staff-photo";
import { Card, CardTitle } from "@/components/ui/card";
import { formatDate } from "@/lib/format";
import { hhmm } from "@/lib/staff-attendance/sheet";
import { classTeacherLabel, isMaskedProfile } from "@/lib/students/staff-profile";
import { teachesLabel } from "@/lib/students/teaching";
import { cn } from "@/lib/utils";

export type StaffProfile = components["schemas"]["StaffProfile"];

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join("");
}

/** One label/value row; empty values say so plainly instead of leaving a blank. */
function Row({ label, value }: { label: string; value?: string | null }) {
  const t = useT();
  return (
    <div className="flex min-w-0 flex-col gap-0.5 border-b border-border/60 py-2.5 last:border-b-0 last:pb-0 first:pt-0">
      <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className={cn("break-words text-[15px] leading-snug", value ? "font-medium" : "text-muted-foreground")}>
        {value ? <bdi>{value}</bdi> : t("acd.staff.notOnRecord")}
      </dd>
    </div>
  );
}

function Group({ title, children, className }: { title: string; children: ReactNode; className?: string }) {
  return (
    <Card className={cn("flex min-w-0 flex-col gap-3", className)}>
      <CardTitle className="text-base">{title}</CardTitle>
      <dl className="flex flex-col">{children}</dl>
    </Card>
  );
}

/**
 * The staff profile as grouped cards: identity header, contact, employment, school role.
 * Read-only by itself — editing is layered on by the office page for staff.manage only,
 * and a masked (view-only) profile never gets edit controls. School branding tokens only.
 */
export function StaffProfileView({ profile, showShift, showTeaching = false, self = false }: { profile: StaffProfile; showShift: boolean; showTeaching?: boolean; self?: boolean }) {
  const t = useT();
  const locale = useLocale() ?? "en";
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);
  const shift =
    profile.shift_start || profile.shift_end
      ? t("sta.shift", { start: hhmm(profile.shift_start) || "?", end: hhmm(profile.shift_end) || "?" })
      : null;
  return (
    <div className="flex flex-col gap-4">
      <Card className="overflow-hidden p-0 md:p-0">
        <div className="bg-gradient-to-br from-primary to-primary/75 px-4 py-5 text-primary-foreground md:px-6">
          <div className="flex min-w-0 items-center gap-4">
            <span className="[&>img]:size-16">
              <StaffAvatar
                staffId={profile.id}
                name={profile.name}
                hasPhoto={profile.has_photo}
                size="lg"
                fallback={
                  <span aria-hidden="true" className="inline-flex size-16 shrink-0 items-center justify-center rounded-full bg-primary-foreground/15 text-xl font-bold ring-1 ring-primary-foreground/25">
                    {initials(profile.name)}
                  </span>
                }
              />
            </span>
            <div className="min-w-0 flex-1">
              <h1 ref={heading} tabIndex={-1} className="break-words text-xl font-bold leading-tight outline-none md:text-2xl">
                <bdi>{profile.name}</bdi>
              </h1>
              <p className="mt-1 break-words text-sm text-primary-foreground/85">
                <Joined parts={[profile.designation, profile.employee_no, profile.branch_name]} />
              </p>
              <p className="mt-2.5 flex flex-wrap gap-1.5">
                <Pill tone={profile.status === "active" ? "good" : "warn"}>{t(`acd.status.${profile.status}`)}</Pill>
                {profile.user_id ? <Pill>{t("acd.staff.hasLogin")}</Pill> : null}
              </p>
            </div>
          </div>
        </div>
      </Card>

      {self ? <p className="text-sm text-muted-foreground">{t("acd.staff.selfNote")}</p> : null}
      {!self && isMaskedProfile(profile) ? (
        <p role="note" className="rounded-xl border bg-muted/50 px-4 py-3 text-sm text-muted-foreground">
          {t("acd.staff.maskedNote")}
        </p>
      ) : null}

      <div className="grid gap-4 md:grid-cols-2">
        <Group title={t("acd.staff.contact")}>
          <Row label={t("acd.staff.phone")} value={profile.phone} />
          <Row label={t("acd.staff.emailLabel")} value={profile.email} />
          <Row label={t("acd.staff.addressLabel")} value={profile.address} />
          <Row label={t("acd.staff.cnicLabel")} value={profile.cnic} />
        </Group>
        <Group title={t("acd.staff.employment")}>
          <Row label={t("acd.staff.designation")} value={profile.designation} />
          <Row label={t("acd.staff.employeeNo")} value={profile.employee_no} />
          <Row label={t("acd.staff.branch")} value={profile.branch_name} />
          <Row label={t("acd.staff.joinedLabel")} value={profile.joined_on ? formatDate(profile.joined_on, locale) : null} />
          {showShift ? <Row label={t("acd.staff.shift")} value={shift} /> : null}
          <Row label={t("acd.staff.status")} value={t(`acd.status.${profile.status}`)} />
        </Group>
        <Group title={t("acd.staff.schoolRole")} className="md:col-span-2">
          <Row
            label={t("acd.staff.loginLabel")}
            value={profile.username ?? (profile.user_id ? t("acd.staff.hasLogin") : t("acd.staff.noLoginLinked"))}
          />
          <div className="flex min-w-0 flex-col gap-1.5 pt-2.5">
            <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{t("acd.staff.classTeacherOf")}</dt>
            <dd>
              {profile.class_teacher_of.length === 0 ? (
                <span className="text-[15px] text-muted-foreground">{t("acd.staff.notClassTeacher")}</span>
              ) : (
                <ul className="flex flex-wrap gap-1.5">
                  {profile.class_teacher_of.map((row) => (
                    <li key={row.section_id}>
                      <Pill>
                        <bdi>{classTeacherLabel(row)}</bdi>
                      </Pill>
                    </li>
                  ))}
                </ul>
              )}
            </dd>
          </div>
          {showTeaching ? (
            <div className="flex min-w-0 flex-col gap-1.5 pt-2.5">
              <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{t("acd.teach.teaches")}</dt>
              <dd>
                {profile.teaching.length === 0 ? (
                  <span className="text-[15px] text-muted-foreground">{t("acd.teach.notTeaching")}</span>
                ) : (
                  <ul className="flex flex-wrap gap-1.5">
                    {profile.teaching.map((row) => (
                      <li key={row.assignment_id}>
                        <Pill>
                          <bdi>{teachesLabel(row)}</bdi>
                        </Pill>
                      </li>
                    ))}
                  </ul>
                )}
              </dd>
            </div>
          ) : null}
        </Group>
      </div>
    </div>
  );
}
