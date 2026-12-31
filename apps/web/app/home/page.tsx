import { Suspense } from "react";
import { SignOutForm } from "@/components/sign-out-form";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { PoweredBy } from "@/components/powered-by";
import { MyAnnouncementsLink } from "@/components/announcements/inbox";
import { MyLeaveLink } from "@/components/staff-leave/links";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { requireUser, sessionOwner } from "@/lib/auth/api";
import { logout } from "@/lib/auth/actions";
import { getServerT } from "@/lib/i18n-server";
import { isParentOnly } from "@/lib/parent/rules";
import { attendanceHref, can, canManageBranding, settingsItems } from "@/lib/school/permissions";
import { StaffAlerts } from "@/components/staff/api-alerts";
import { staffAlertsHome } from "@/lib/staff/alerts";
import { announcementsEnabled } from "@/lib/announcements/flags";
import { SchoolLogo } from "@/components/branding/school-logo";
import { staffLeaveEnabled } from "@/lib/staff-leave/flags";
import { MyProfileLink } from "@/components/students/staff-profile-page";
import { MyClassesLink } from "@/components/students/my-classes-page";
import { adminDashboardEnabled } from "@/lib/dashboard/flags";
import { canSeeDashboard } from "@/lib/dashboard/summary";
import { staffProfileEnabled, teachingAssignmentsEnabled } from "@/lib/students/flags";
import { payrollEnabled } from "@/lib/payroll/flags";
import { MyPayslipsLink } from "@/components/payroll/my";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";

// API mode (M1 slice 1): the signed-in landing page, from GET /auth/me. Role areas come in slice 2.
export default async function HomePage() {
  if (!isApiMode()) notFound();
  const t = await getServerT();
  const school = await getCurrentTenant();
  const { tenant, branding } = school;
  const me = await requireUser("/home");
  if (isParentOnly(me.roles)) redirect("/parent");
  const attendance = attendanceHref(me.permissions);
  const alertsHome = staffAlertsHome({
    profileEnabled: staffProfileEnabled(school),
    attendanceView: can(me.permissions, "attendance.view"),
  });

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex h-14 items-center gap-3 bg-primary bg-[image:var(--primary-gradient)] px-4 text-primary-foreground">
        <SchoolLogo name={branding.short_name} logoUrl={branding.logo_url} size={32} />
        <p className="min-w-0 flex-1 truncate text-base font-semibold">{tenant.name}</p>
        <SignOutForm action={logout} owner={await sessionOwner(me.id)}>
          <Button type="submit" variant="ghost" className="px-3 text-primary-foreground hover:bg-white/15">
            {t("shell.signOut")}
          </Button>
        </SignOutForm>
      </header>
      <main className="mx-auto flex w-full max-w-md flex-1 flex-col gap-4 p-4">
        <h1 className="text-lg font-semibold">{t("auth.home.title")}</h1>
        <Card>
          <CardTitle>{t("auth.home.signedInAs", { username: me.username })}</CardTitle>
          <CardDescription>{t("auth.home.menusSoon")}</CardDescription>
          {adminDashboardEnabled(school) && canSeeDashboard(me.permissions) ? (
            <Link href="/admin" className="mt-4 flex min-h-11 items-center justify-center rounded-md bg-primary bg-[image:var(--primary-gradient)] px-4 text-sm font-medium text-primary-foreground hover:opacity-90">
              {t("nav.dashboard")}
            </Link>
          ) : null}
          {attendance ? (
            <Link href={attendance} className="mt-4 flex min-h-11 items-center justify-center rounded-md bg-primary bg-[image:var(--primary-gradient)] px-4 text-sm font-medium text-primary-foreground hover:opacity-90">
              {t("nav.attendance")}
            </Link>
          ) : null}
          {me.permissions.includes("fees.view") ? (
            <Link href="/admin/fees" className="mt-4 flex min-h-11 items-center justify-center rounded-md bg-primary bg-[image:var(--primary-gradient)] px-4 text-sm font-medium text-primary-foreground hover:opacity-90">
              {t("nav.fees")}
            </Link>
          ) : null}
          {settingsItems(me.permissions).length > 0 || canManageBranding(me.permissions) ? (
            <Link
              href="/admin/settings"
              className="mt-4 flex min-h-11 items-center justify-center rounded-md bg-primary bg-[image:var(--primary-gradient)] px-4 text-sm font-medium text-primary-foreground hover:opacity-90"
            >
              {t("sch.home.settings")}
            </Link>
          ) : null}
          {announcementsEnabled(school) ? (
            me.permissions.includes("announcements.view") ? (
              <Link href="/admin/announcements" className="mt-4 flex min-h-11 items-center justify-center rounded-md bg-primary bg-[image:var(--primary-gradient)] px-4 text-sm font-medium text-primary-foreground hover:opacity-90">
                {t("nav.announcements")}
              </Link>
            ) : (
              <Suspense fallback={null}>
                <MyAnnouncementsLink
                  href="/admin/my-announcements"
                  className="mt-4 flex min-h-11 items-center justify-center rounded-md bg-primary bg-[image:var(--primary-gradient)] px-4 text-sm font-medium text-primary-foreground hover:opacity-90"
                />
              </Suspense>
            )
          ) : null}
          {staffLeaveEnabled(school) ? (
            <Suspense fallback={null}>
              <MyLeaveLink
                href="/admin/my-leave"
                className="mt-4 flex min-h-11 items-center justify-center rounded-md bg-primary bg-[image:var(--primary-gradient)] px-4 text-sm font-medium text-primary-foreground hover:opacity-90"
              />
            </Suspense>
          ) : null}
          {teachingAssignmentsEnabled(school) ? (
            <Suspense fallback={null}>
              <MyClassesLink
                href="/admin/my-classes"
                className="mt-4 flex min-h-11 items-center justify-center rounded-md border px-4 text-sm font-medium hover:bg-muted"
              />
            </Suspense>
          ) : null}
          {staffProfileEnabled(school) ? (
            <Suspense fallback={null}>
              <MyProfileLink
                href="/admin/my-profile"
                className="mt-4 flex min-h-11 items-center justify-center rounded-md border px-4 text-sm font-medium hover:bg-muted"
              />
            </Suspense>
          ) : null}
          {payrollEnabled(school) ? (
            <Suspense fallback={null}>
              <MyPayslipsLink
                href="/admin/my-payslips"
                className="mt-4 flex min-h-11 items-center justify-center rounded-md border px-4 text-sm font-medium hover:bg-muted"
              />
            </Suspense>
          ) : null}
          <a
            href="/change-password"
            className="mt-4 flex min-h-11 items-center justify-center rounded-md border px-4 text-sm font-medium hover:bg-muted"
          >
            {t("auth.home.changePassword")}
          </a>
        </Card>
        {/* The phone-alerts card must always have a reachable home. My
            profile exists only with staff_profile + students; without it
            both profile routes 404, so the full card lives here (turn-on
            while enabled, turn-off-only when off with a phone) whatever
            attendance.view says. With the profile reachable, this screen
            only carries the app-off turn-off card when the teacher area
            is closed (no attendance.view — the attendance module off
            strips it and the teacher layout guard redirects here), so no
            duplicate card. The API keeps status/unsubscribe reachable
            independent of staff_profile/students; the card renders
            nothing for a login that may not subscribe. */}
        {alertsHome !== "none" ? (
          <Suspense fallback={null}>
            <StaffAlerts from="/home" userId={me.id} appOff={alertsHome === "app-off"} />
          </Suspense>
        ) : null}
      </main>
      {branding.show_powered_by ? <PoweredBy /> : null}
    </div>
  );
}
