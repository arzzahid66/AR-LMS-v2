import Link from "next/link";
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

// Parent phone alerts: one subscription for every push the school can send
// (attendance, live-class reminders, teacher messages). The API status is
// the source of truth: `enabled` (parent portal + any whole push pair on)
// shows the turn-on card; with alerts switched off but a phone still
// registered, the card stays on More as a turn-off home so no phone is
// stranded (the API keeps status/unsubscribe reachable).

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
  if (settings.kind !== "ok" || !settings.data.enabled || !settings.data.public_key) return null;
  return <PhoneAlertsSync worker={await workerFor(me.id, school)} publicKey={settings.data.public_key} />;
}

/**
 * The alerts card. Lives where a parent looks for it: on More (the
 * account-settings home, where they turn it off again) and as a one-time
 * hint on Home. Nothing at all when alerts are off and no phone is
 * registered; when they were switched off after subscribing, the More card
 * stays in turn-off-only form. The "present" mute switch is
 * attendance-specific, so it shows only when the status says
 * `mute_available` — never at a live/chat-only school.
 */
export async function ParentAlerts({ home = false }: { home?: boolean }) {
  const school = await getCurrentTenant();
  const pairOn = alertsEnabled(school);
  const me = await parentUser(home ? "/parent" : "/parent/more");
  const settings = await getAlerts();
  if (settings.kind !== "ok") {
    // No pair on and the status could not be read: stay invisible rather than
    // adding an error card at schools without the feature.
    if (home || !pairOn) return null;
    return (
      <Card id="phone-alerts" className="flex scroll-mt-24 flex-col gap-3">
        <CardTitle>{getT()("al.title")}</CardTitle>
        <PartFailed />
      </Card>
    );
  }
  const { enabled, phones, public_key, sending_configured, mute_present, mute_available } = settings.data;
  if (!enabled && (home || phones === 0)) return null;
  // Turn-off only when subscribing would be refused (alerts off), or when
  // the server cannot send yet but a phone is registered to remove.
  const turnOffOnly = !enabled || (!sending_configured && phones > 0);
  return (
    <AlertsCard
      worker={await workerFor(me.id, school)}
      publicKey={sending_configured ? public_key : null}
      mutePresent={mute_available ? mute_present : undefined}
      intro={turnOffOnly ? "al.introOff" : "al.intro"}
      home={home}
      turnOffOnly={turnOffOnly}
    />
  );
}

/**
 * Chat screen: one quiet line pointing at the More card, only while no
 * phone is registered yet — a parent who came for messages learns here
 * that new ones can reach their phone, without a second full card
 * crowding the conversations. Gone once any phone is on.
 */
export async function ParentChatAlertsHint() {
  const school = await getCurrentTenant();
  if (!alertsEnabled(school)) return null;
  const settings = await getAlerts();
  if (settings.kind !== "ok") return null;
  const { enabled, phones, sending_configured } = settings.data;
  if (!enabled || !sending_configured || phones > 0) return null;
  const t = getT();
  return (
    <p className="text-sm leading-6 text-muted-foreground" data-testid="chat-alerts-hint">
      {t("al.chatHint")}{" "}
      <Link
        href="/parent/more#phone-alerts"
        className="-my-2.5 inline-flex min-h-11 items-center align-middle font-semibold text-primary underline underline-offset-2"
      >
        {t("al.turnOn")}
      </Link>
    </p>
  );
}
