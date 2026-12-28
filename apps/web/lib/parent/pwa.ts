// Parent PWA (M5): pure helpers for the bottom nav, install card and shell lifecycle.
// No Next.js imports, so it is unit-tested with a fake environment (mirrors push.ts).
// Nothing about a child is stored: the install dismissal is a timestamp, keyed by school.
import { mergedWorker, ownerOf, registerWorker, scriptUrlOf, workerUrl } from "@/lib/parent/push";

/** Sub-pages keep their section lit; area homes match exactly (e.g. /parent vs /parent/fees). */
export function navActive(href: string, pathname: string): boolean {
  const isSection = href.split("/").length > 2;
  return pathname === href || (isSection && pathname.startsWith(`${href}/`));
}

/** Carry the chosen child (or any kept param) into a menu link. */
export function navHref(href: string, keepParam: string | undefined, kept: string | null): string {
  return keepParam && kept ? `${href}?${new URLSearchParams({ [keepParam]: kept })}` : href;
}

export const DISMISS_MS = 30 * 24 * 60 * 60 * 1000; // install card stays away 30 days

export function dismissalKey(slug: string): string {
  return `fss_pwa_install_dismissed:${slug}`;
}

/** A stored dismissal timestamp still counts; anything unreadable counts as never dismissed. */
export function installDismissed(stored: string | null, now: number): boolean {
  const at = stored === null ? NaN : Number(stored);
  return Number.isFinite(at) && at <= now && now - at < DISMISS_MS;
}

export function isStandalone(nav: { standalone?: boolean }, standaloneDisplay: boolean): boolean {
  return Boolean(nav.standalone) || standaloneDisplay;
}

/** Which install card (if any) this phone gets: Chromium prompt, iOS steps, or none. */
export function installCardKind(input: {
  standalone: boolean;
  dismissed: boolean;
  hasPrompt: boolean;
  iosNeedsHomeScreen: boolean;
}): "prompt" | "ios" | null {
  if (input.standalone || input.dismissed) return null;
  if (input.hasPrompt) return "prompt";
  if (input.iosNeedsHomeScreen) return "ios";
  return null;
}

/** The school key inside a session owner: "<slug>:<user>" on shared hosts,
 * "host:<hostname>:<user>" on a school domain (lib/auth/api.ts sessionOwner).
 * Shell caches/dismissals are keyed by that slug-or-hostname. */
export function ownerSchoolKey(owner: string | null | undefined): string | null {
  if (!owner) return null;
  const parts = owner.split(":");
  const key = parts[0] === "host" && parts[1] ? parts[1] : parts[0];
  return key || null;
}

/** Shell caches are public branding + static assets, keyed by school slug (see public/sw.js). */
export const SHELL_CACHE = /^fss-shell-v\d+-/;
export const isShellCache = (name: string): boolean => SHELL_CACHE.test(name);

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null; // private mode: the card simply shows again
  }
}

export function readDismissal(slug: string): string | null {
  try {
    return storage()?.getItem(dismissalKey(slug)) ?? null;
  } catch {
    return null;
  }
}

export function writeDismissal(slug: string, now: number): void {
  try {
    storage()?.setItem(dismissalKey(slug), String(now));
  } catch {}
}

export function clearDismissal(slug: string): void {
  try {
    storage()?.removeItem(dismissalKey(slug));
  } catch {}
}

/** This school's shell caches only (exact slug: "noor" must not match "al-noor"). */
const ownShellCache = (slug: string) => new RegExp(`^fss-shell-v\\d+-${slug.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);

/**
 * Sign-out on this phone: every non-shell cache goes (nothing personal may outlive the
 * login), other schools' shells go too, and so does the install dismissal. This school's
 * public branded shell stays, so an installed app still opens offline to the offline
 * page. Never throws.
 */
export async function clearPhoneCaches(slug: string | null): Promise<void> {
  if (slug) clearDismissal(slug);
  try {
    if (typeof caches === "undefined") return;
    const keep = slug ? ownShellCache(slug) : null;
    const names = await caches.keys();
    await Promise.all(names.filter((name) => !(keep ? keep.test(name) : isShellCache(name))).map((name) => caches.delete(name)));
  } catch {}
}

/**
 * A subscription left by another login (shared phone, session expired, school switched
 * without sign-out) must never be taken over or kept alive under this login: its alerts
 * name that login's child. Close shown alerts, unsubscribe, and unregister so the old
 * owner cannot be merged back into the next registration. Returns true when a live
 * subscription for `owner` remains.
 */
async function dropForeignSubscription(registration: ServiceWorkerRegistration, owner: string): Promise<boolean> {
  const existing = ownerOf(registration);
  const sub = await registration.pushManager?.getSubscription().catch(() => null);
  if (!existing || existing === owner) return Boolean(sub);
  try {
    for (const shown of (await registration.getNotifications?.()) ?? []) shown.close();
  } catch {}
  try {
    await sub?.unsubscribe();
  } catch {}
  await registration.unregister().catch(() => false);
  return false;
}

/**
 * Flag on: register the unified worker with the shell. The registrar never writes the
 * alerts owner itself — that would defeat syncPhone's "another login's subscription is
 * removed, never taken over" check. It only preserves this login's owner already on the
 * phone (registerWorker merges) and drops a foreign login's subscription first.
 */
export async function registerPwa(slug: string, owner: string): Promise<void> {
  if (!("serviceWorker" in navigator)) return;
  const existing = await navigator.serviceWorker.getRegistration("/");
  if (existing) await dropForeignSubscription(existing, owner);
  await registerWorker({ slug, pwa: true });
}

/**
 * Flag turned off: the next parent visit deletes this school's shell caches and puts the
 * worker back to push-only — re-registering with the alerts owner when this login's
 * subscription is live, unregistering only when there is none. Another school's worker
 * and shell (shared origin) and a worker that never had the shell are left exactly as
 * they are; a foreign login's subscription is dropped, never preserved. Never throws;
 * the next visit tries again.
 */
export async function cleanupPwa(slug: string, owner: string): Promise<void> {
  try {
    if (typeof caches !== "undefined") {
      const own = ownShellCache(slug);
      const names = await caches.keys();
      await Promise.all(names.filter((name) => own.test(name)).map((name) => caches.delete(name)));
    }
    if (!("serviceWorker" in navigator)) return;
    const registration = await navigator.serviceWorker.getRegistration("/");
    const scriptURL = scriptUrlOf(registration);
    if (!registration || !scriptURL) return;
    const params = new URL(scriptURL).searchParams;
    const workerSlug = params.get("s") ?? params.get("o")?.split(":")[0];
    if (params.get("pwa") !== "1" || workerSlug !== slug) return;
    if (await dropForeignSubscription(registration, owner)) {
      const pushOnly = mergedWorker({ pwa: false }, scriptURL);
      await navigator.serviceWorker.register(workerUrl(pushOnly), { scope: "/", updateViaCache: "none" });
    } else if (ownerOf(registration) === owner || !ownerOf(registration)) {
      await registration.unregister();
    }
    // Foreign owner: dropForeignSubscription already unregistered the worker.
  } catch {}
}
