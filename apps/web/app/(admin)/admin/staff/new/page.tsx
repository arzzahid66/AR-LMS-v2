import { notFound } from "next/navigation";
import { PageHeader } from "@/components/school/bits";
import { NoAccess } from "@/components/school/server-bits";
import { NewStaffForm } from "@/components/students/forms";
import { getServerT } from "@/lib/i18n-server";
import { settingsUser } from "@/lib/school/access";
import { scall, signal } from "@/lib/school/api";
import { branchChoices, can } from "@/lib/school/permissions";
import { staffProfileEnabled } from "@/lib/students/flags";
import { enabledModules, getCurrentTenant, isApiMode } from "@/lib/tenant";

export default async function Page() {
  if (!isApiMode()) notFound();
  const t = await getServerT();
  const me = await settingsUser("/admin/staff/new");
  if (!can(me.permissions, "staff.manage")) return <NoAccess />;
  const [branches, users] = await Promise.all([
    can(me.permissions, "branches.view") ? scall((c) => c.GET("/api/v1/branches", { cache: "no-store", signal: signal() })) : null,
    can(me.permissions, "users.view") ? scall((c) => c.GET("/api/v1/users", { cache: "no-store", signal: signal() })) : null,
  ]);
  const branchList = branches?.kind === "ok" ? branchChoices(me.allowed_branch_ids, branches.data.filter((b) => b.is_active)).map((b) => ({ id: b.id, name: b.name })) : [];
  const school = await getCurrentTenant();
  const showShift = enabledModules(school).includes("attendance");
  const userList = users?.kind === "ok" ? users.data.filter((u) => u.status === "active").map((u) => ({ id: u.id, name: u.username })) : [];
  return (
    <>
      <PageHeader title={t("acd.staff.add")} back={{ href: "/admin/staff", label: t("acd.staff.title") }} />
      <NewStaffForm branches={branchList} users={userList} showShift={showShift} showProfileFields={staffProfileEnabled(school)} />
    </>
  );
}
