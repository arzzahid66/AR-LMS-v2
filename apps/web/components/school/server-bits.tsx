import { notFound } from "next/navigation";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { getServerT } from "@/lib/i18n-server";
import type { SResult } from "@/lib/school/api";

// Server-only companions to bits.tsx: these read the device's chosen
// language from the locale cookie, so they cannot live in the shared
// (client-imported) bits file.

export async function NoAccess() {
  const t = await getServerT();
  return (
    <Card role="alert">
      <CardTitle>{t("sch.noAccess.title")}</CardTitle>
      <CardDescription>{t("sch.noAccess.body")}</CardDescription>
    </Card>
  );
}

/** Shown instead of a page whose data call did not return 200: no access, gone (404) or server down. */
export async function LoadProblem({ result }: { result: Exclude<SResult<unknown>, { kind: "ok" }> }) {
  const t = await getServerT();
  if (result.kind === "not_found") notFound();
  if (result.kind === "forbidden") return <NoAccess />;
  return (
    <Card role="alert">
      <CardTitle>{t("sch.loadFailed.title")}</CardTitle>
      <CardDescription>{t("sch.loadFailed.body")}</CardDescription>
    </Card>
  );
}
