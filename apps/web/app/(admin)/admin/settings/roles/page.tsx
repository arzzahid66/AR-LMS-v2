import { PageHeader, Pill, RowLink } from "@/components/school/bits";
import { LoadProblem, NoAccess } from "@/components/school/server-bits";
import { CreateRoleForm } from "@/components/school/forms";
import { getServerT } from "@/lib/i18n-server";
import { scall, signal } from "@/lib/school/api";
import { settingsUser } from "@/lib/school/access";
import { can } from "@/lib/school/permissions";
import { SettingsLayout } from "@/components/school/settings-layout";

export default async function Page() {
  const t = await getServerT();
  const me = await settingsUser("/admin/settings/roles");
  if (!can(me.permissions, "roles.view")) return <NoAccess />;
  const r = await scall((c) => c.GET("/api/v1/roles", { cache: "no-store", signal: signal() }));
  if (r.kind !== "ok") return <LoadProblem result={r} />;
  return (
    <SettingsLayout section="roles">
      <PageHeader title={t("sch.roles.title")} description={t("sch.roles.desc")} back={{ href: "/admin/settings", label: t("sch.back") }} />
      {can(me.permissions, "roles.manage") ? <CreateRoleForm /> : null}
      {r.data.length === 0 ? <p className="text-sm">{t("sch.roles.empty")}</p> : null}
      <ul className="flex flex-col gap-2">
        {r.data.map((role) => (
          <li key={role.id}>
            <RowLink href={`/admin/settings/roles/${role.id}`}>
              <span className="flex items-center justify-between gap-2">
                <span className="min-w-0 break-words font-semibold">{role.name}</span>
                <Pill>{role.is_system ? t("sch.badge.system") : t("sch.badge.custom")}</Pill>
              </span>
              <span className="text-sm text-muted-foreground">{t("sch.roles.permCount", { count: String(role.permissions.length) })}</span>
            </RowLink>
          </li>
        ))}
      </ul>
    </SettingsLayout>
  );
}
