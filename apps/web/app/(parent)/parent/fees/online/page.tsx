import { notFound } from "next/navigation";
import { ParentOnlineFees } from "@/components/online-fees/parent";
import { ChildSwitch, childName, loadChild } from "@/components/parent/api-shared";
import { PageHeader } from "@/components/school/bits";
import { LoadProblem } from "@/components/school/server-bits";
import { getServerT } from "@/lib/i18n-server";
import { onlineFeesEnabled } from "@/lib/online-fees/flags";
import { getChallans, getFees, getOnlineFees } from "@/lib/parent/data";
import { one } from "@/lib/parent/views";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (!isApiMode() || !onlineFeesEnabled(await getCurrentTenant())) notFound();
  const t = await getServerT();
  const q = await searchParams;
  const { stop, child, items } = await loadChild("/parent/fees/online", one(q.child));
  if (!child) return stop;
  const [online, challans, fees, school] = await Promise.all([
    getOnlineFees(child.id),
    getChallans(child.id, 1),
    getFees(child.id),
    getCurrentTenant(),
  ]);
  const header = (
    <PageHeader title={t("of.parentTitle")} description={t("of.parentDesc", { name: childName(child) })} />
  );
  if (online.kind !== "ok") {
    return (
      <div className="flex max-w-md flex-col gap-4 [overflow-wrap:anywhere]">
        {header}
        <ChildSwitch items={items} current={child.id} path="/parent/fees/online" />
        <LoadProblem result={online} />
      </div>
    );
  }
  return (
    <div className="flex max-w-md flex-col gap-4 [overflow-wrap:anywhere]">
      {header}
      <ChildSwitch items={items} current={child.id} path="/parent/fees/online" />
      <ParentOnlineFees
        childId={child.id}
        accounts={online.data.accounts}
        challans={challans.kind === "ok" ? challans.data.items : []}
        submissions={online.data.submissions}
        school={{
          name: school.tenant.name,
          shortName: school.branding.short_name,
          logoUrl: school.branding.logo_url,
        }}
        today={fees.kind === "ok" ? fees.data.today : new Date().toISOString().slice(0, 10)}
      />
    </div>
  );
}
