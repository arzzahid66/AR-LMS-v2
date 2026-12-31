"use client";

import { useT } from "@/components/locale-provider";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { removePhone, savePhone, setMutePresent, type AlertResult } from "@/lib/parent/alert-actions";
import { alertsView } from "@/lib/parent/alerts-view";
import { endPhone, phoneState, syncPhone, turnOn, type PhoneKeys, type PhoneState, type Worker } from "@/lib/parent/push";
import type { MessageKey } from "@/messages/en";

// Alerts on this phone (parent M3, reused for teacher/staff): the browser is asked for
// permission only after a tap on "Turn on". `save`/`remove` pick the API surface.

const DISMISSED = "fss_alerts_hint"; // holds "<school>:<user>": the Home card was closed by this login

const STATE_TEXT: Record<PhoneState, MessageKey> = {
  on: "al.on",
  off: "al.off",
  blocked: "al.blocked",
  unsupported: "al.unsupported",
  ios: "al.ios",
};

export type SavePhone = (phone: PhoneKeys, owner: string) => Promise<AlertResult>;
export type RemovePhone = (endpoint: string) => Promise<void>;

/** On every app load: re-send this phone to the server, or drop another login's subscription. */
export function PhoneAlertsSync({ worker, publicKey, save = savePhone }: { worker: Worker; publicKey: string; save?: SavePhone }) {
  const { owner, name, body, slug, pwa } = worker;
  useEffect(() => {
    // Explicit slug+pwa from the server: sync must neither drop the shell (flag on)
    // nor resurrect it by merging a stale script URL (flag off).
    void syncPhone({ owner, name, body, slug, pwa }, publicKey, (phone) => save(phone, owner)).catch(() => {}); // next load tries again
  }, [owner, name, body, slug, pwa, publicKey, save]);
  return null;
}

export function AlertsCard({
  worker,
  publicKey,
  mutePresent,
  home = false,
  intro = "al.intro",
  testId = "alerts-card",
  save = savePhone,
  remove = removePhone,
  turnOffOnly = false,
  compactWhenOn = false,
  manageHref,
}: {
  worker: Worker;
  publicKey: string | null; // null: the server cannot send yet
  /** Parent only; leave undefined (staff) and no mute switch is shown. */
  mutePresent?: boolean;
  /** Home: a hint that can be closed, only while there is something for the parent to do. */
  home?: boolean;
  intro?: MessageKey;
  testId?: string;
  save?: SavePhone;
  remove?: RemovePhone;
  /** Staff whose alerts were switched off (feature off / inactive) but who still has a
   *  phone registered: no Turn on is offered, and the card hides itself when this
   *  browser has no subscription (nothing to turn off here). */
  turnOffOnly?: boolean;
  /** Live classes: once on, shrink to one status line so the classes stay
   *  first on the page; the full card lives on My profile. */
  compactWhenOn?: boolean;
  /** Where the compact line's Manage link goes (the full card's home). */
  manageHref?: string;
}) {
  const t = useT();
  const [state, setState] = useState<PhoneState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);
  const [muted, setMuted] = useState(mutePresent ?? false);
  const [hidden, setHidden] = useState(home);
  const [turnedOnHere, setTurnedOnHere] = useState(false);
  const { owner } = worker;

  useEffect(() => {
    let live = true;
    phoneState(owner)
      .catch((): PhoneState => "unsupported")
      .then((next) => {
        if (!live) return;
        setState(next);
        if (home) setHidden(readDismissed() === owner);
      });
    return () => {
      live = false;
    };
  }, [owner, home]);

  async function enable() {
    if (!publicKey) return;
    setBusy(true);
    setError(null);
    const result = await turnOn(worker, publicKey); // asks for permission: must be the first await
    if (result.kind === "ok") {
      const saved = await save(result.phone, owner).catch(() => "failed" as const);
      if (saved === "ok") {
        setState("on");
        setTurnedOnHere(true);
      } else {
        await endPhone(); // never say "on" for a phone the school does not know
        setState("off");
        setError(saved === "unsupported" ? "al.err.service" : saved === "not_set_up" ? "al.notReady" : "al.err.on");
      }
    } else if (result.kind === "blocked") setState("blocked");
    else if (result.kind === "failed") setError("al.err.on");
    setBusy(false);
  }

  async function disable() {
    setBusy(true);
    setError(null);
    const endpoint = await endPhone();
    setState("off");
    // The phone has stopped already; the server also finds out at the next alert.
    if (endpoint) await remove(endpoint).catch(() => {});
    setBusy(false);
  }

  async function mute(next: boolean) {
    setMuted(next);
    setError(null);
    if (!(await setMutePresent(next, owner).catch(() => false))) {
      setMuted(!next);
      setError("al.err.mute");
    }
  }

  const view = alertsView({ state, turnOffOnly, compactWhenOn, turnedOnHere, home });
  if (home && (hidden || !publicKey || !(state === "off" || state === "ios" || turnedOnHere))) return null;
  // Turn-off home only: this browser has no subscription, so there is nothing to do here.
  if (turnOffOnly && state === "off") return null;

  if (view.compact) {
    return (
      <Card className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-3 md:py-3" data-testid={testId}>
        <p className="text-sm font-medium" role="status">
          {t("al.on")}
        </p>
        {manageHref ? (
          <a href={manageHref} className="text-sm font-semibold text-primary underline-offset-4 hover:underline">
            {t("al.manage")}
          </a>
        ) : null}
      </Card>
    );
  }

  return (
    <Card
      id={home ? undefined : "phone-alerts"}
      className="flex scroll-mt-24 flex-col gap-3"
      data-testid={testId}
    >
      <CardTitle>{t("al.title")}</CardTitle>
      <CardDescription className="mt-0">{t(intro)}</CardDescription>
      {!publicKey && !turnOffOnly ? (
        <p className="text-sm font-medium">{t("al.notReady")}</p>
      ) : state === null ? (
        <p className="text-sm text-muted-foreground">{t("al.checking")}</p>
      ) : (
        <>
          {view.showStatus ? (
            <p className="text-sm font-medium" role="status">
              {t(STATE_TEXT[state])}
            </p>
          ) : null}
          {view.showTurnOn ? (
            <Button type="button" className="w-full sm:w-auto sm:self-start" onClick={enable} disabled={busy}>
              {busy ? t("al.turningOn") : t("al.turnOn")}
            </Button>
          ) : null}
          {view.showTurnOff ? (
            <Button type="button" variant="outline" className="w-full sm:w-auto sm:self-start" onClick={disable} disabled={busy}>
              {busy ? t("al.turningOff") : t("al.turnOff")}
            </Button>
          ) : null}
        </>
      )}
      {error ? (
        <p role="alert" className="rounded-md bg-danger px-3 py-2 text-sm text-danger-foreground">
          {t(error)}
        </p>
      ) : null}
      {publicKey && !home && mutePresent !== undefined ? (
        <div className="flex items-center justify-between gap-2 border-t pt-3">
          <div className="min-w-0">
            <p className="text-sm font-medium">{t("al.mute")}</p>
            <p className="text-xs text-muted-foreground">{t("al.muteHint")}</p>
          </div>
          <Switch checked={muted} onCheckedChange={mute} label={t("al.mute")} stateLabel={muted ? t("al.yes") : t("al.no")} />
        </div>
      ) : null}
      {home && state !== "on" ? (
        <Button
          type="button"
          variant="ghost"
          className="w-full sm:w-auto sm:self-start"
          onClick={() => {
            writeDismissed(owner);
            setHidden(true);
          }}
        >
          {t("al.notNow")}
        </Button>
      ) : null}
    </Card>
  );
}

// Storage can be refused (private mode): then the hint simply shows again.
function readDismissed(): string | null {
  try {
    return window.localStorage.getItem(DISMISSED);
  } catch {
    return null;
  }
}

function writeDismissed(owner: string): void {
  try {
    window.localStorage.setItem(DISMISSED, owner);
  } catch {}
}
