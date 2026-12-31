import { notFound } from "next/navigation";
import { ActionButton } from "@/components/school/action-button";
import { PageHeader, Pill } from "@/components/school/bits";
import { LoadProblem, NoAccess } from "@/components/school/server-bits";
import { BranchForm } from "@/components/school/forms";
import { Card, CardDescription } from "@/components/ui/card";
import { getServerT } from "@/lib/i18n-server";
import { setBranchActive } from "@/lib/school/actions";
import { UUID_RE, scall, signal } from "@/lib/school/api";
import { settingsUser } from "@/lib/school/access";
import { can } from "@/lib/school/permissions";
import { SettingsLayout } from "@/components/school/settings-layout";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const t = await getServerT();
  const { id } = await params;
  if (!UUID_RE.test(id)) notFound();
  const me = await settingsUser(`/admin/settings/branches/${id}`);
  if (!can(me.permissions, "branches.view")) return <NoAccess />;
  const r = await scall((c) => c.GET("/api/v1/branches/{branch_id}", { params: { path: { branch_id: id } }, cache: "no-store", signal: signal() }));
  if (r.kind !== "ok") return <LoadProblem result={r} />;
  const b = r.data;
  const manage = can(me.permissions, "branches.manage");
  return (
    <SettingsLayout section="branches">
      <PageHeader title={b.name} back={{ href: "/admin/settings/branches", label: t("sch.branches.title") }} />
      <div className="flex gap-1">
        {b.is_main ? <Pill>{t("sch.badge.main")}</Pill> : null}
        {b.is_active ? <Pill tone="good">{t("sch.badge.active")}</Pill> : <Pill tone="warn">{t("sch.badge.inactive")}</Pill>}
      </div>
      {manage ? (
        <>
          <BranchForm branch={{ id: b.id, name: b.name, address: b.address ?? null }} />
          <Card className="flex flex-col gap-3">
            {b.is_main ? (
              <CardDescription>{t("sch.branches.mainNote")}</CardDescription>
            ) : (
              <ActionButton
                action={setBranchActive}
                fields={{ branch_id: b.id, active: b.is_active ? "0" : "1" }}
                label={b.is_active ? t("sch.branches.deactivate") : t("sch.branches.activate")}
                confirm={b.is_active}
              />
            )}
          </Card>
        </>
      ) : (
        <>
          {b.address ? <p className="text-sm">{b.address}</p> : null}
          <p className="text-sm text-muted-foreground">{t("sch.viewOnly")}</p>
        </>
      )}
    </SettingsLayout>
  );
}
