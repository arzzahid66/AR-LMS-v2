import { AlertsCard, PhoneAlertsSync } from "@/components/parent/alerts-card";
import { PartFailed } from "@/components/parent/api-shared";
import { Card, CardTitle } from "@/components/ui/card";
import { sessionOwner } from "@/lib/auth/api";
import { getT } from "@/lib/i18n";
import { alertsEnabled } from "@/lib/parent/alerts";
import { getAlerts, parentUser } from "@/lib/parent/data";
import type { Worker } from "@/lib/parent/push";
import { parentPwaEnabled } from "@/lib/parent/pwa-flags";
import { getCurrentTenant, type ShellTenant } from "@/lib/tenant";

/** What the service worker is registered with: this login, and the school's name for a plain alert. */
async function workerFor(userId: string, school: ShellTenant): Promise<Worker> {
  // slug + explicit pwa: turning alerts on/off must never drop (or resurrect) the shell.
  return {
    owner: await sessionOwner(userId),
    name: school.tenant.name,
    body: getT()("al.fallback"),
    slug: school.tenant.slug,
    pwa: parentPwaEnabled(school),
  };
}

export async function ParentAlertsSync() {
  const school = await getCurrentTenant();
  if (!alertsEnabled(school)) return null;
  const me = await parentUser("/parent");
  const settings = await getAlerts();
  if (settings.kind !== "ok" || !settings.data.public_key) return null;
  return <PhoneAlertsSync worker={await workerFor(me.id, school)} publicKey={settings.data.public_key} />;
}

/** The alerts card (More, and once on Home). Nothing at all when the school has alerts off. */
export async function ParentAlerts({ home = false }: { home?: boolean }) {
  const school = await getCurrentTenant();
  if (!alertsEnabled(school)) return null;
  const me = await parentUser(home ? "/parent" : "/parent/more");
  const settings = await getAlerts();
  if (settings.kind !== "ok") {
    return home ? null : (
      <Card id="phone-alerts" className="flex scroll-mt-24 flex-col gap-3">
        <CardTitle>{getT()("al.title")}</CardTitle>
        <PartFailed />
      </Card>
    );
  }
  const { public_key, sending_configured, mute_present } = settings.data;
  return (
    <AlertsCard worker={await workerFor(me.id, school)} publicKey={sending_configured ? public_key : null} mutePresent={mute_present} home={home} />
  );
}
