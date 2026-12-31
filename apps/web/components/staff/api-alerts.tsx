import Link from "next/link";
import { cache } from "react";
import { AlertsCard, PhoneAlertsSync } from "@/components/parent/alerts-card";
import { PartFailed } from "@/components/parent/api-shared";
import { Card, CardTitle } from "@/components/ui/card";
import { requireUser, sessionOwner } from "@/lib/auth/api";
import { getT } from "@/lib/i18n";
import { removeStaffPhone, saveStaffPhone } from "@/lib/parent/alert-actions";
import type { Worker } from "@/lib/parent/push";
import { parentPwaEnabled } from "@/lib/parent/pwa-flags";
import { scall, signal } from "@/lib/school/api";
import { staffAlertsCard, staffAlertsEnabled } from "@/lib/staff/alerts";
import { getCurrentTenant, type ShellTenant } from "@/lib/tenant";

// Teacher/staff phone alerts: the parent card and push logic against the staff
// endpoints, so a host teacher can actually receive the live-class reminder.
// The API status is the source of truth: `enabled` (a whole (module, flag)
// pair on and the staff record active) shows the turn-on card; with alerts
// switched off but a phone still registered, the card stays as a turn-off
// home so no phone is stranded (the API keeps status/unsubscribe reachable).

/** This login's staff alert settings. Once per request (layout sync + card share it). */
const getStaffAlerts = cache(() =>
  scall((c) => c.GET("/api/v1/staff/alerts", { cache: "no-store", signal: signal() })),
);

/** What the service worker is registered with: this login, and the school's name for a plain alert. */
async function workerFor(userId: string, school: ShellTenant): Promise<Worker> {
  // slug + explicit pwa, as the parent card: turning alerts on/off must never
  // drop (or resurrect) the installed app's shell on a shared phone.
  return {
    owner: await sessionOwner(userId),
    name: school.tenant.name,
    body: getT()("al.staff.fallback"),
    slug: school.tenant.slug,
    pwa: parentPwaEnabled(school),
  };
}

/** On every teacher/admin screen: re-send this phone to the server, or drop another login's. */
export async function StaffAlertsSync({ from = "/teacher" }: { from?: string } = {}) {
  const school = await getCurrentTenant();
  if (!staffAlertsEnabled(school)) return null;
  const me = await requireUser(from);
  const settings = await getStaffAlerts();
  if (settings.kind !== "ok" || !settings.data.enabled || !settings.data.public_key) return null;
  return (
    <PhoneAlertsSync
      worker={await workerFor(me.id, school)}
      publicKey={settings.data.public_key}
      save={saveStaffPhone}
    />
  );
}

/**
 * The alerts card. Lives where a teacher looks for it: on Live classes (the
 * reminder it enables) and on My profile (the account-settings home, where
 * they turn it off again). Nothing at all when this login has no staff record
 * (the API says so), or when alerts are off and no phone is registered. When
 * alerts were switched off (feature off / staff inactive) but a phone is
 * still registered, the card stays in turn-off-only form: the backend keeps
 * unsubscribe reachable for exactly this, so the phone is never stranded.
 *
 * `appOff`: the signed-in home a staff login lands on when the teacher area
 * is closed (attendance module off strips `attendance.view`, the teacher
 * layout guard redirects to /home, and My profile / Live classes never
 * render). Turn-off only — even while a chat/live pair keeps alerts enabled
 * and sending — and nothing (not even an error card) when no phone is
 * registered. Mirrors `ParentAlerts appOff`.
 */
export async function StaffAlerts({ from, userId, intro = "al.staff.intro", appOff = false }: { from: string; userId?: string; intro?: "al.staff.intro" | "al.staff.introLive"; appOff?: boolean }) {
  const school = await getCurrentTenant();
  const pairOn = staffAlertsEnabled(school);
  const me = userId ? { id: userId } : await requireUser(from);
  const settings = await getStaffAlerts();
  if (settings.kind === "forbidden") return null;
  if (settings.kind !== "ok") {
    // No pair on and the status could not be read: stay invisible rather than
    // adding an error card to every profile at schools without the feature.
    // Same on the app-off home: its one job is the way back into the app.
    if (appOff || !pairOn) return null;
    return (
      <Card id="phone-alerts" className="flex scroll-mt-24 flex-col gap-3" data-testid="staff-alerts-card">
        <CardTitle>{getT()("al.title")}</CardTitle>
        <PartFailed />
      </Card>
    );
  }
  const { enabled, phones, public_key, sending_configured } = settings.data;
  const card = staffAlertsCard({ enabled, phones, sendingConfigured: sending_configured, appOff });
  if (card === "hidden") return null;
  const turnOffOnly = card === "turn-off-only";
  return (
    <AlertsCard
      worker={await workerFor(me.id, school)}
      publicKey={!appOff && sending_configured ? public_key : null}
      intro={appOff ? "al.staff.introAppOff" : turnOffOnly ? "al.staff.introOff" : intro}
      testId="staff-alerts-card"
      save={saveStaffPhone}
      remove={removeStaffPhone}
      turnOffOnly={turnOffOnly}
      compactWhenOn={!appOff && intro === "al.staff.introLive"}
      manageHref={appOff ? undefined : "/teacher/my-profile#phone-alerts"}
    />
  );
}

/**
 * Chat inbox: one quiet line pointing at the My profile card, only while
 * no phone is registered yet — a teacher whose school runs chat (maybe
 * without live classes) learns here that new parent messages can reach
 * their phone, without a second full card crowding the inbox. Gone once
 * any phone is on.
 */
export async function StaffChatAlertsHint({ base }: { base: string }) {
  const school = await getCurrentTenant();
  if (!staffAlertsEnabled(school)) return null;
  const settings = await getStaffAlerts();
  if (settings.kind !== "ok") return null;
  const { enabled, phones, sending_configured } = settings.data;
  if (!enabled || !sending_configured || phones > 0) return null;
  const t = getT();
  const profile = base.startsWith("/teacher") ? "/teacher/my-profile" : "/admin/my-profile";
  return (
    <p className="text-sm leading-6 text-muted-foreground" data-testid="chat-alerts-hint">
      {t("al.chatHint")}{" "}
      <Link
        href={`${profile}#phone-alerts`}
        className="-my-2.5 inline-flex min-h-11 items-center align-middle font-semibold text-primary underline underline-offset-2"
      >
        {t("al.turnOn")}
      </Link>
    </p>
  );
}
