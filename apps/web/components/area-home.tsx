import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { getServerT } from "@/lib/i18n-server";
import { getRole } from "@/lib/session";
import { getCurrentTenant } from "@/lib/tenant";

/** Placeholder home of a role area (real screens come in later slices). */
export async function AreaHome() {
  const t = await getServerT();
  const role = await getRole();
  const { tenant } = await getCurrentTenant();
  return (
    <Card>
      <CardTitle>{t("home.welcome")}</CardTitle>
      {role ? (
        <CardDescription>{t("home.body", { role: t(`role.${role}`), school: tenant.name })}</CardDescription>
      ) : null}
      <CardDescription>{t("placeholder.body")}</CardDescription>
    </Card>
  );
}
