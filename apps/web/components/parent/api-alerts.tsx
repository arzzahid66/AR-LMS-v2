import Link from "next/link";
import { AlertsCard, PhoneAlertsSync } from "@/components/parent/alerts-card";
import { PartFailed } from "@/components/parent/api-shared";
import { Card, CardTitle } from "@/components/ui/card";
import { sessionOwner } from "@/lib/auth/api";
import { getServerT } from "@/lib/i18n-server";
import { alertsEnabled, parentAlertsCard, parentAlertsHintVisible } from "@/lib/parent/alerts";
import { getAlerts, parentUser } from "@/lib/parent/data";
import type { Worker } from "@/lib/parent/push";
import { parentPwaEnabled } from "@/lib/parent/pwa-flags";
import { getCurrentTenant, type ShellTenant } from "@/lib/tenant";

// Parent phone alerts: one subscription for every push the school can send
// (attendance, live-class reminders, teacher messages, announcements,
// daily diary, exam results, leave decisions, fee challans). The API status is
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
    body: (await getServerT())("al.fallback"),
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
 *
 * `appOff`: the layout's app-off screen (parent portal or `students`
 * module off). Children never render there, so More/Home are unreachable
 * and this is the only turn-off home left; the API keeps status and
 * unsubscribe reachable for exactly this. Turn-off only, no mute switch,
 * and nothing (not even an error card) when no phone is registered.
 */
export async function ParentAlerts({ home = false, appOff = false }: { home?: boolean; appOff?: boolean }) {
  const school = await getCurrentTenant();
  const pairOn = alertsEnabled(school);
  const me = await parentUser(home || appOff ? "/parent" : "/parent/more");
  const settings = await getAlerts();
  if (settings.kind !== "ok") {
    // No pair on and the status could not be read: stay invisible rather than
    // adding an error card at schools without the feature. Same on the
    // app-off screen: its one job is the off message.
    if (home || appOff || !pairOn) return null;
    return (
      <Card id="phone-alerts" className="flex scroll-mt-24 flex-col gap-3">
        <CardTitle>{(await getServerT())("al.title")}</CardTitle>
        <PartFailed />
      </Card>
    );
  }
  const { enabled, phones, public_key, sending_configured, mute_present, mute_available } = settings.data;
  const card = parentAlertsCard({ enabled, phones, sendingConfigured: sending_configured, home, appOff });
  if (card === "hidden") return null;
  const turnOffOnly = card === "turn-off-only";
  return (
    <AlertsCard
      worker={await workerFor(me.id, school)}
      publicKey={!appOff && sending_configured ? public_key : null}
      mutePresent={!appOff && mute_available ? mute_present : undefined}
      intro={appOff ? "al.introAppOff" : turnOffOnly ? "al.introOff" : "al.intro"}
      home={home}
      turnOffOnly={turnOffOnly}
    />
  );
}

/**
 * One quiet line pointing at the More card, only while no phone is
 * registered yet — a parent who came for messages/announcements/diary/results/leave/fees learns
 * here that new ones can reach their phone, without a second full card
 * crowding the screen. Gone once any phone is on.
 */
async function parentAlertsHint(hint: "al.chatHint" | "al.announcementHint" | "al.diaryHint" | "al.examsHint" | "al.leaveHint" | "al.feesHint", testId: string) {
  const school = await getCurrentTenant();
  if (!alertsEnabled(school)) return null;
  const settings = await getAlerts();
  if (settings.kind !== "ok") return null;
  const { enabled, phones, sending_configured } = settings.data;
  if (!parentAlertsHintVisible({ enabled, phones, sendingConfigured: sending_configured })) return null;
  // Server-rendered: a bare client-side translate cannot read the locale cookie here and
  // would always render English in the first HTML.
  const t = await getServerT();
  return (
    <p className="text-sm leading-6 text-muted-foreground lg:col-span-2" data-testid={testId}>
      {t(hint)}{" "}
      <Link
        href="/parent/more#phone-alerts"
        className="-my-2.5 inline-flex min-h-11 items-center align-middle font-semibold text-primary underline underline-offset-2"
      >
        {t("al.turnOn")}
      </Link>
    </p>
  );
}

export async function ParentChatAlertsHint() {
  return parentAlertsHint("al.chatHint", "chat-alerts-hint");
}

/** Announcements screen: the same quiet line (new notices can ring). */
export async function ParentAnnouncementAlertsHint() {
  return parentAlertsHint("al.announcementHint", "announcement-alerts-hint");
}

/** Diary screen: the same quiet line (new homework diary can ring). */
export async function ParentDiaryAlertsHint() {
  return parentAlertsHint("al.diaryHint", "diary-alerts-hint");
}

/** Exams screen: the same quiet line (published results can ring). */
export async function ParentExamsAlertsHint() {
  return parentAlertsHint("al.examsHint", "exams-alerts-hint");
}

/** Leave screen: the same quiet line (the school's decision can ring). */
export async function ParentLeaveAlertsHint() {
  return parentAlertsHint("al.leaveHint", "leave-alerts-hint");
}

/** Fees screen: the same quiet line (a new challan can ring). */
export async function ParentFeesAlertsHint() {
  return parentAlertsHint("al.feesHint", "fees-alerts-hint");
}
