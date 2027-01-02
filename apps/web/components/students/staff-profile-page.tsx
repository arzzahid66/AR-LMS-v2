import Link from "next/link";
import { PageHeader } from "@/components/school/bits";
import { LoadProblem, NoAccess } from "@/components/school/server-bits";
import { ActionButton } from "@/components/school/action-button";
import { AssignedClasses } from "@/components/students/assigned-classes";
import { StaffProfileEditor } from "@/components/students/staff-profile-form";
import { StaffPhotoCard } from "@/components/students/staff-photo";
import { StaffProfileView } from "@/components/students/staff-profile-view";
import { StaffAlerts } from "@/components/staff/api-alerts";
import { Card, CardDescription } from "@/components/ui/card";
import { getServerT } from "@/lib/i18n-server";
import { settingsUser } from "@/lib/school/access";
import { scall, signal } from "@/lib/school/api";
import { branchChoices, can } from "@/lib/school/permissions";
import { setStaffStatus } from "@/lib/students/actions";
import { teachingAssignmentsEnabled } from "@/lib/students/flags";
import { isMaskedProfile } from "@/lib/students/staff-profile";
import { enabledModules, getCurrentTenant } from "@/lib/tenant";

/** Office view of one staff profile (flag `staff_profile` checked by the route). Editing needs
 *  staff.manage — and never on a masked profile (manage in another branch only), so masked
 *  values can never be saved back over the real record. The API re-checks everything. */
export async function StaffProfilePage({ staffId }: { staffId: string }) {
  const t = await getServerT();
  const me = await settingsUser(`/admin/staff/${staffId}`);
  if (!can(me.permissions, "staff.view")) return <NoAccess />;
  const r = await scall((c) =>
    c.GET("/api/v1/students/staff/{staff_id}", { params: { path: { staff_id: staffId } }, cache: "no-store", signal: signal() }),
  );
  if (r.kind !== "ok") return <LoadProblem result={r} />;
  const profile = r.data;
  const school = await getCurrentTenant();
  const showShift = enabledModules(school).includes("attendance");
  const showTeaching = teachingAssignmentsEnabled(school);
  const canEdit = can(me.permissions, "staff.manage") && !isMaskedProfile(profile);
  const back = { href: "/admin/staff", label: t("acd.staff.title") };
  // Assigned classes: section/subject options for the pickers (academics.view);
  // editing needs academics.manage and never on a masked profile.
  const [classes, subjects] = can(me.permissions, "academics.view")
    ? await Promise.all([
        scall((c) => c.GET("/api/v1/students/classes", { cache: "no-store", signal: signal() })),
        scall((c) => c.GET("/api/v1/students/subjects", { cache: "no-store", signal: signal() })),
      ])
    : [null, null];
  const assigned = (
    <AssignedClasses
      staffId={profile.id}
      classTeacherOf={profile.class_teacher_of}
      teaching={profile.teaching}
      sections={
        classes?.kind === "ok"
          ? classes.data
              .filter((c) => c.branch_id === profile.branch_id)
              .flatMap((c) => c.sections.map((sec) => ({ id: sec.id, label: `${c.name} - ${sec.name}`, subjectIds: c.subject_ids })))
          : []
      }
      subjects={subjects?.kind === "ok" ? subjects.data.map((x) => ({ id: x.id, name: x.name })) : []}
      teachingEnabled={showTeaching}
      canManage={can(me.permissions, "academics.manage") && !isMaskedProfile(profile)}
    />
  );

  if (!canEdit) {
    return (
      <div className="flex w-full flex-col gap-4">
        <PageHeader title={t("acd.staff.profile")} back={back} />
        <StaffProfileView profile={profile} showShift={showShift} showTeaching={showTeaching} />
        <StaffPhotoCard staffId={profile.id} name={profile.name} hasPhoto={profile.has_photo} canManage={false} />
        {assigned}
      </div>
    );
  }

  const [branches, users] = await Promise.all([
    can(me.permissions, "branches.view") ? scall((c) => c.GET("/api/v1/branches", { cache: "no-store", signal: signal() })) : null,
    can(me.permissions, "users.view") ? scall((c) => c.GET("/api/v1/users", { cache: "no-store", signal: signal() })) : null,
  ]);
  const branchList =
    branches?.kind === "ok"
      ? branchChoices(me.allowed_branch_ids, branches.data.filter((b) => b.is_active || b.id === profile.branch_id)).map((b) => ({ id: b.id, name: b.name }))
      : [];
  // Without branches.view the branch cannot be changed here, but the form still needs its current value.
  const branchOptions = branchList.some((b) => b.id === profile.branch_id) ? branchList : [{ id: profile.branch_id, name: profile.branch_name }, ...branchList];
  const userList = users?.kind === "ok" ? users.data.filter((u) => u.status === "active").map((u) => ({ id: u.id, name: u.username })) : [];
  if (profile.user_id && profile.username && !userList.some((u) => u.id === profile.user_id)) {
    userList.push({ id: profile.user_id, name: profile.username });
  }

  return (
    <div className="flex w-full flex-col gap-4">
      <PageHeader title={t("acd.staff.profile")} back={back} />
      <StaffProfileEditor profile={profile} branches={branchOptions} users={userList} showShift={showShift} showTeaching={showTeaching} />
      <StaffPhotoCard staffId={profile.id} name={profile.name} hasPhoto={profile.has_photo} canManage />
      {assigned}
      <Card className="flex flex-col gap-2">
        <p className="text-sm text-muted-foreground">{t("acd.staff.status")}: {t(`acd.status.${profile.status}`)}</p>
        <ActionButton
          action={setStaffStatus}
          fields={{ staff_id: profile.id, status: profile.status === "active" ? "inactive" : "active" }}
          label={profile.status === "active" ? t("acd.staff.deactivate") : t("acd.staff.activate")}
          variant="ghost"
          confirm
        />
      </Card>
    </div>
  );
}

/** One's own staff profile, read-only (`base` = the area this login came from). An unlinked
 *  login gets a friendly message, not an error page. */
export async function MyStaffProfilePage({ base }: { base: "/admin/my-profile" | "/teacher/my-profile" }) {
  const t = await getServerT();
  const r = await scall((c) => c.GET("/api/v1/students/staff/me", { cache: "no-store", signal: signal() }));
  const header = (
    <PageHeader
      title={t("acd.staff.myProfile")}
      back={base === "/teacher/my-profile" ? { href: "/teacher", label: t("slv.backTeacher") } : { href: "/home", label: t("slv.backHome") }}
    />
  );
  if (r.kind === "forbidden") {
    // No staff record (a typical admin/principal login): the profile
    // itself is a dead end, but the phone-alerts card must still live
    // here — office inquiry pushes ring exactly these logins. The card
    // hides itself when this login may not subscribe.
    return (
      <div className="flex w-full flex-col gap-4">
        {header}
        <Card role="alert">
          <CardDescription>{t("acd.staff.notLinked")}</CardDescription>
        </Card>
        <StaffAlerts from={base} />
      </div>
    );
  }
  if (r.kind !== "ok") {
    return (
      <div className="flex w-full flex-col gap-4">
        {header}
        <LoadProblem result={r} />
      </div>
    );
  }
  const school = await getCurrentTenant();
  const showShift = enabledModules(school).includes("attendance");
  return (
    <div className="flex w-full flex-col gap-4">
      {header}
      <StaffProfileView profile={r.data} showShift={showShift} showTeaching={teachingAssignmentsEnabled(school)} self />
      <StaffPhotoCard staffId={r.data.id} name={r.data.name} hasPhoto={r.data.has_photo} canManage={false} />
      <StaffAlerts from={base} />
    </div>
  );
}

/** The way to one's own profile, beside the my-leave link. Hidden when this login has no
 *  linked staff record (the API says so), so nobody is led to a dead end. */
export async function MyProfileLink({ href, className }: { href: string; className?: string }) {
  const t = await getServerT();
  const r = await scall((c) => c.GET("/api/v1/students/staff/me", { cache: "no-store", signal: signal() }));
  if (r.kind === "forbidden") return null;
  if (className) {
    return (
      <Link href={href} className={className}>
        {t("acd.staff.myProfile")}
      </Link>
    );
  }
  return (
    <Link href={href} className="flex min-h-11 flex-col gap-1 rounded-xl border bg-card p-4 text-card-foreground shadow-sm hover:bg-muted">
      <span className="min-w-0 break-words font-semibold">{t("acd.staff.myProfile")}</span>
    </Link>
  );
}
