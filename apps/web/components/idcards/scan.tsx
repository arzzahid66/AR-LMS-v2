import { ScanClient } from "@/components/idcards/scan-client";
import { PageHeader } from "@/components/school/bits";
import { LoadProblem, NoAccess } from "@/components/school/server-bits";
import { requireUser } from "@/lib/auth/api";
import { getServerT } from "@/lib/i18n-server";
import { loadGateBranches } from "@/lib/idcards/pickers";
import { canScanCards, canViewCards } from "@/lib/idcards/rules";
import { scall, signal } from "@/lib/school/api";

const get = () => ({ cache: "no-store" as const, signal: signal() });

/**
 * Gate scan screen (office `/admin/idcards/scan`, teacher
 * `/teacher/idcards/scan`): branch + entry/exit, camera/manual scan, recent
 * scans. Needs idcards.scan; branches come from the scan-scoped pickers
 * endpoint, recent scans only when the login also holds idcards.view (the
 * session list on this screen works either way).
 */
export async function GateScanPage({ base }: { base: "/admin/idcards/scan" | "/teacher/idcards/scan" }) {
  const t = await getServerT();
  const me = await requireUser(base);
  if (!canScanCards(me.permissions)) return <NoAccess />;
  const [scans, branches] = await Promise.all([
    canViewCards(me.permissions)
      ? scall((c) => c.GET("/api/v1/idcards/scans", { ...get(), params: { query: { page_size: 10 } } }))
      : null,
    loadGateBranches(),
  ]);
  if (scans && scans.kind !== "ok" && scans.kind !== "forbidden") return <LoadProblem result={scans} />;
  return (
    <div className="flex w-full flex-col gap-4 [overflow-wrap:anywhere]">
      <PageHeader
        title={t("id.scanTitle")}
        description={t("id.scanDesc")}
        back={base === "/admin/idcards/scan" ? { href: "/admin/idcards", label: t("id.back") } : undefined}
      />
      <ScanClient branches={branches} initialScans={scans?.kind === "ok" ? scans.data.items : []} />
    </div>
  );
}
