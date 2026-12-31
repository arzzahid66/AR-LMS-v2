"use client";

import { useT } from "@/components/locale-provider";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { needsHomeScreen, registerWorker, scriptUrlOf } from "@/lib/parent/push";
import { installDismissed, isStandalone, ownerSchoolKey, readDismissal, writeDismissal } from "@/lib/parent/pwa";
import { installBannerKind, isMobileDevice } from "@/lib/pwa-install";

// Mobile "Install app" banner on the school login page (every role, before
// sign-in): Chromium's beforeinstallprompt on Android, Share → Add to Home
// Screen steps on iPhone Safari. Mobile only, never once installed, and a
// dismissal is remembered for 30 days (shared with the parent install card).
// Registering the school shell worker here is what makes the login page
// installable at all; it caches only public branding/offline/static files.

type InstallPrompt = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

const standaloneNow = () =>
  isStandalone(navigator as Navigator & { standalone?: boolean }, window.matchMedia("(display-mode: standalone)").matches);

export function InstallBanner({ slug, schoolName }: { slug: string; schoolName: string }) {
  const t = useT();
  const [kind, setKind] = useState<"prompt" | "ios" | null>(null);
  const [busy, setBusy] = useState(false);
  const promptRef = useRef<InstallPrompt | null>(null);

  useEffect(() => {
    // Make this page installable: register the school shell worker, preserving
    // any alerts owner already on this phone (registerWorker merges). A worker
    // belonging to another school/login is left exactly as it is — the parent
    // layout owns that cleanup, and a login page must never drop someone's
    // alerts subscription.
    void (async () => {
      if (!("serviceWorker" in navigator)) return;
      const existing = await navigator.serviceWorker.getRegistration("/");
      const scriptURL = scriptUrlOf(existing);
      if (scriptURL) {
        const params = new URL(scriptURL).searchParams;
        const workerSchool = params.get("s") ?? ownerSchoolKey(params.get("o"));
        if (workerSchool && workerSchool !== slug) return;
      }
      await registerWorker({ slug, pwa: true });
    })().catch(() => {});
    const decide = () =>
      setKind(
        installBannerKind({
          standalone: standaloneNow(),
          dismissed: installDismissed(readDismissal(slug), Date.now()),
          hasPrompt: promptRef.current !== null,
          iosNeedsHomeScreen: needsHomeScreen(navigator, standaloneNow()),
          mobile: isMobileDevice(navigator, window.matchMedia("(max-width: 767px)").matches),
        }),
      );
    const onPrompt = (event: Event) => {
      event.preventDefault();
      promptRef.current = event as InstallPrompt;
      decide();
    };
    const onInstalled = () => {
      promptRef.current = null;
      setKind(null);
    };
    decide();
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, [slug]);

  if (!kind) return null;

  const dismiss = () => {
    writeDismissal(slug, Date.now());
    setKind(null);
  };

  const install = async () => {
    if (!promptRef.current) return;
    setBusy(true);
    try {
      await promptRef.current.prompt();
      const choice = await promptRef.current.userChoice;
      promptRef.current = null;
      if (choice.outcome === "accepted") setKind(null);
      else dismiss(); // the browser will not offer again for a while either
    } catch {
      setKind(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      data-testid="install-banner"
      role="region"
      aria-label={t("pp.pwa.installTitle", { school: schoolName })}
      className="fixed inset-x-3 bottom-3 z-50 mx-auto w-auto max-w-md rounded-2xl border bg-card p-4 pb-[max(1rem,env(safe-area-inset-bottom))] text-card-foreground shadow-[var(--shadow-pop)]"
    >
      <div className="flex items-start gap-3">
        {/* eslint-disable-next-line @next/next/no-img-element -- the school's own app icon */}
        <img src={`/manifest/${slug}/icon/192`} alt="" width={48} height={48} className="size-12 shrink-0 rounded-xl shadow-sm ring-1 ring-primary/20" />
        <div className="min-w-0 flex-1">
          <p className="font-bold leading-snug">
            <bdi>{t("pp.pwa.installTitle", { school: schoolName })}</bdi>
          </p>
          <p className="mt-0.5 text-[13px] leading-snug text-muted-foreground">{t("pp.pwa.installBody")}</p>
        </div>
        <button
          type="button"
          onClick={dismiss}
          aria-label={t("pwa.install.dismiss")}
          className="-me-1 -mt-1 flex size-11 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </div>
      {kind === "ios" ? (
        <ol className="mt-3 list-decimal space-y-1 rounded-xl bg-muted/60 px-4 py-3 ps-9 text-sm font-medium">
          <li>{t("pp.pwa.iosStep1")}</li>
          <li>{t("pp.pwa.iosStep2")}</li>
          <li>{t("pp.pwa.iosStep3")}</li>
        </ol>
      ) : (
        <Button type="button" onClick={install} disabled={busy} className="mt-3 min-h-12 w-full text-base">
          <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5 shrink-0" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 3v12M7 10l5 5 5-5M4 21h16" />
          </svg>
          {t("pp.pwa.install")}
        </Button>
      )}
    </div>
  );
}
