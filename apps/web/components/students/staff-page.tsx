import Link from "next/link";
import { PageHeader, Pill } from "@/components/school/bits";
import { LoadProblem, NoAccess } from "@/components/school/server-bits";
import { ActionButton } from "@/components/school/action-button";
import { StaffAvatar } from "@/components/students/staff-photo";
import { ShiftForm } from "@/components/students/forms";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { getServerT } from "@/lib/i18n-server";
import { settingsUser } from "@/lib/school/access";
import { scall, signal } from "@/lib/school/api";
import { can } from "@/lib/school/permissions";
import { setStaffStatus } from "@/lib/students/actions";
import { staffProfileEnabled } from "@/lib/students/flags";
import { hhmm } from "@/lib/staff-attendance/sheet";
import { enabledModules, getCurrentTenant } from "@/lib/tenant";

export async function ApiStaffPage({ q: rawQ }: { q?: string }) {
  const t = await getServerT();
  const me = await settingsUser("/admin/staff");
  if (!can(me.permissions, "staff.view")) return <NoAccess />;
  const q = (rawQ ?? "").trim().slice(0, 100);
  const r = await scall((c) =>
    c.GET("/api/v1/students/staff", { params: { query: { q: q || undefined, page_size: 100 } }, cache: "no-store", signal: signal() }),
  );
  if (r.kind !== "ok") return <LoadProblem result={r} />;
  const manage = can(me.permissions, "staff.manage");
  const school = await getCurrentTenant();
  const shifts = enabledModules(school).includes("attendance");
  const profile = staffProfileEnabled(school);
  return (
    <div className="flex w-full flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <PageHeader title={t("acd.staff.title")} description={t("acd.staff.desc")} />
        {manage ? (
          <Link href="/admin/staff/new" className={buttonVariants()}>
            {t("acd.staff.add")}
          </Link>
        ) : null}
      </div>
      <form role="search" className="flex gap-2">
        <label htmlFor="staff-q" className="sr-only">
          {t("acd.staff.search")}
        </label>
        <input id="staff-q" name="q" type="search" defaultValue={q} placeholder={t("acd.staff.search")} className={fieldClass} />
        <button type="submit" className={buttonVariants({ variant: "outline" })}>
          {t("acd.students.searchBtn")}
        </button>
      </form>
      <p className="text-sm text-muted-foreground" aria-live="polite">
        {t("acd.staff.count", { shown: String(r.data.items.length), total: String(r.data.total) })}
      </p>
      {r.data.items.length === 0 ? (
        <Card>
          <p className="text-sm">{q ? t("acd.staff.noMatch") : t("acd.staff.empty")}</p>
        </Card>
      ) : (
        <ul className="flex flex-col gap-2">
          {r.data.items.map((s) => (
            <li key={s.id}>
              <Card className="flex flex-col gap-2 p-3 md:p-4">
                {profile ? (
                  <Link
                    href={`/admin/staff/${s.id}`}
                    aria-label={t("acd.staff.viewProfile", { name: s.name })}
                    className="-m-1 flex min-h-11 items-center gap-3 rounded-lg p-1 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <StaffAvatar staffId={s.id} name={s.name} hasPhoto={s.has_photo} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-semibold">{s.name}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {[s.employee_no, s.designation, s.phone].filter(Boolean).join(" · ")}
                      </span>
                      {shifts && (s.shift_start || s.shift_end) ? (
                        <span className="block text-xs text-muted-foreground">{t("sta.shift", { start: hhmm(s.shift_start) || "?", end: hhmm(s.shift_end) || "?" })}</span>
                      ) : null}
                    </span>
                    <span className="flex shrink-0 flex-col items-end gap-1">
                      <Pill tone={s.status === "active" ? "good" : "warn"}>{t(`acd.status.${s.status}`)}</Pill>
                      {s.user_id ? <Pill>{t("acd.staff.hasLogin")}</Pill> : null}
                    </span>
                    <span className="flex min-h-11 shrink-0 items-center rounded-md border px-3 text-sm font-medium">{t("acd.staff.view")}</span>
                  </Link>
                ) : (
                  <div className="flex items-center gap-3">
                    <StaffAvatar staffId={s.id} name={s.name} hasPhoto={s.has_photo} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-semibold">{s.name}</p>
                      <p className="truncate text-xs text-muted-foreground">
                        {[s.employee_no, s.designation, s.phone].filter(Boolean).join(" · ")}
                      </p>
                      {shifts && (s.shift_start || s.shift_end) ? (
                        <p className="text-xs text-muted-foreground">{t("sta.shift", { start: hhmm(s.shift_start) || "?", end: hhmm(s.shift_end) || "?" })}</p>
                      ) : null}
                    </div>
                    <span className="flex flex-col items-end gap-1">
                      <Pill tone={s.status === "active" ? "good" : "warn"}>{t(`acd.status.${s.status}`)}</Pill>
                      {s.user_id ? <Pill>{t("acd.staff.hasLogin")}</Pill> : null}
                    </span>
                  </div>
                )}
                {/* With profiles on, shift times are edited on the profile page; the card stays uncluttered. */}
                {manage && shifts && !profile ? (
                  <details>
                    {/* aria-label, not hidden text: the name must stay on the page only once */}
                    <summary aria-label={`${t("acd.staff.shiftTimes")}: ${s.name}`} className="flex min-h-11 cursor-pointer items-center text-sm font-medium underline">
                      {t("acd.staff.shiftTimes")}
                    </summary>
                    <ShiftForm staffId={s.id} start={hhmm(s.shift_start)} end={hhmm(s.shift_end)} />
                  </details>
                ) : null}
                <p className="flex flex-wrap items-center gap-2">
                  {can(me.permissions, "academics.view") && s.status === "active" ? (
                    <Link
                      href={profile ? `/admin/staff/${s.id}` : "/admin/academics?tab=teaching"}
                      aria-label={`${t("acd.staff.assignClasses")}: ${s.name}`}
                      className={buttonVariants({ variant: "outline" })}
                    >
                      {t("acd.staff.assignClasses")} →
                    </Link>
                  ) : null}
                  {manage ? (
                    <ActionButton action={setStaffStatus} fields={{ staff_id: s.id, status: s.status === "active" ? "inactive" : "active" }} label={s.status === "active" ? t("acd.staff.deactivate") : t("acd.staff.activate")} variant="ghost" confirm />
                  ) : null}
                </p>
              </Card>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
