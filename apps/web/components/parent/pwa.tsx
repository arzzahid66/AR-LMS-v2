"use client";

import { useT } from "@/components/locale-provider";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { needsHomeScreen } from "@/lib/parent/push";
import { cleanupPwa, installCardKind, installDismissed, isStandalone, readDismissal, registerPwa, writeDismissal } from "@/lib/parent/pwa";

// Parent PWA (M5), mounted only when the school has parent_pwa + parent_portal on:
// registers the unified worker with the offline shell, shows the offline banner, and
// offers the school's branded install. Flag off mounts ParentPwaCleanup instead.

type InstallPrompt = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

// Chromium fires beforeinstallprompt once, possibly before the install card mounts
// (home/More): the registrar in the layout captures it for the card.
let deferredPrompt: InstallPrompt | null = null;
const PROMPT_EVENT = "fss-install-prompt";

const standaloneNow = () =>
  isStandalone(navigator as Navigator & { standalone?: boolean }, window.matchMedia("(display-mode: standalone)").matches);

/** Registers the shell worker and keeps the offline banner honest. `owner` is only the
 *  guard for a foreign login's subscription; the registrar never writes the alerts
 *  owner (that is syncPhone/turnOn, after their ownership check). */
export function ParentPwa({ slug, owner }: { slug: string; owner: string }) {
  const t = useT();
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    void registerPwa(slug, owner).catch(() => {});
    const onPrompt = (event: Event) => {
      event.preventDefault();
      deferredPrompt = event as InstallPrompt;
      window.dispatchEvent(new Event(PROMPT_EVENT));
    };
    const sync = () => setOffline(!navigator.onLine);
    sync();
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("online", sync);
    window.addEventListener("offline", sync);
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("online", sync);
      window.removeEventListener("offline", sync);
    };
  }, [slug, owner]);

  if (!offline) return null;
  return (
    <p role="status" data-testid="offline-banner" className="mb-4 w-full max-w-5xl rounded-xl bg-warning px-4 py-3 text-sm font-medium text-warning-foreground">
      {t("pp.pwa.offlineBanner")}
    </p>
  );
}

/** Flag off: undo this school's shell on this phone, keep this login's live alerts. */
export function ParentPwaCleanup({ slug, owner }: { slug: string; owner: string }) {
  useEffect(() => {
    void cleanupPwa(slug, owner);
  }, [slug, owner]);
  return null;
}

/** Branded install card (home + More, small screens only). Hidden once installed or
 *  dismissed for 30 days; iOS gets Share → Add to Home Screen steps instead of a button. */
export function ParentInstallCard({ slug, schoolName }: { slug: string; schoolName: string }) {
  const t = useT();
  const [kind, setKind] = useState<"prompt" | "ios" | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const decide = () =>
      setKind(
        installCardKind({
          standalone: standaloneNow(),
          dismissed: installDismissed(readDismissal(slug), Date.now()),
          hasPrompt: deferredPrompt !== null,
          iosNeedsHomeScreen: needsHomeScreen(navigator, standaloneNow()),
        }),
      );
    decide();
    const onInstalled = () => {
      deferredPrompt = null;
      setKind(null);
    };
    window.addEventListener(PROMPT_EVENT, decide);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener(PROMPT_EVENT, decide);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, [slug]);

  if (!kind) return null;

  const dismiss = () => {
    writeDismissal(slug, Date.now());
    setKind(null);
  };

  const install = async () => {
    if (!deferredPrompt) return;
    setBusy(true);
    try {
      await deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      deferredPrompt = null;
      if (choice.outcome === "accepted") setKind(null);
      else dismiss(); // the browser will not offer again for a while either
    } catch {
      setKind(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card data-testid="install-card" className="flex flex-col gap-3 md:hidden">
      <div className="flex items-center gap-3">
        {/* eslint-disable-next-line @next/next/no-img-element -- the school's own app icon */}
        <img src={`/manifest/${slug}/icon/192`} alt="" width={48} height={48} className="size-12 shrink-0 rounded-xl shadow-sm" />
        <div className="min-w-0">
          <CardTitle className="truncate">
            <bdi>{t("pp.pwa.installTitle", { school: schoolName })}</bdi>
          </CardTitle>
          <CardDescription className="mt-0">{t("pp.pwa.installBody")}</CardDescription>
        </div>
      </div>
      {kind === "ios" ? (
        <ol className="list-decimal space-y-1 ps-5 text-sm font-medium">
          <li>{t("pp.pwa.iosStep1")}</li>
          <li>{t("pp.pwa.iosStep2")}</li>
          <li>{t("pp.pwa.iosStep3")}</li>
        </ol>
      ) : (
        <Button type="button" onClick={install} disabled={busy}>
          {t("pp.pwa.install")}
        </Button>
      )}
      <Button type="button" variant="ghost" onClick={dismiss}>
        {t("al.notNow")}
      </Button>
    </Card>
  );
}
