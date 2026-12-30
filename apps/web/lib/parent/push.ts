// The browser side of parent alerts (M3): this phone's push subscription. No Next.js imports, so it is
// unit-tested with a fake environment. Nothing about a child is stored: who turned alerts on is part of
// the service worker's own address.

export type PhoneKeys = { endpoint: string; p256dh: string; auth: string };

/** `owner` is "<school>:<user id>"; name and body are what a push that cannot be read shows.
 *  `pwa` (M5): true registers the offline shell too (`s=<slug>&pwa=1`), false is push-only
 *  and must drop any shell a phone already has. Undefined (older callers) keeps whatever
 *  the phone already runs, so neither side can silently switch the other off. */
export type Worker = { owner: string; name: string; body: string; slug?: string; pwa?: boolean };

/**
 * Set for a moment when a sign-out starts, so that nothing turns the phone on again: not another tab, and
 * not the service worker (the server reads it too, lib/parent/alert-actions.ts). Signing in removes it.
 */
export const LEAVING_COOKIE = "fss_alerts_leaving";

export function markSigningOut(): void {
  document.cookie = `${LEAVING_COOKIE}=1; Max-Age=120; Path=/; SameSite=Lax`;
}

const signingOut = () => document.cookie.split("; ").includes(`${LEAVING_COOKIE}=1`);

export type PhoneState = "unsupported" | "ios" | "blocked" | "on" | "off";

/** The one worker address builder: alerts (`o/n/b`) and the PWA shell (`s/pwa`) share a
 *  single registration, so every registration carries both halves it knows about. */
export function workerUrl(worker: Partial<Worker>): string {
  const params = new URLSearchParams();
  if (worker.owner) params.set("o", worker.owner);
  if (worker.name) params.set("n", worker.name);
  if (worker.body) params.set("b", worker.body);
  if (worker.pwa) {
    if (worker.slug) params.set("s", worker.slug);
    params.set("pwa", "1");
  }
  const query = params.toString();
  return query ? `/sw.js?${query}` : "/sw.js";
}

/** Fill what `desired` does not say from the worker already on the phone: a PWA registration
 *  keeps the alerts owner, an alerts registration keeps `pwa=1` — unless `pwa` is explicitly
 *  false (flag off), which is the one deliberate way the shell is dropped. */
export function mergedWorker(desired: Partial<Worker>, scriptURL: string | null | undefined): Partial<Worker> {
  if (!scriptURL) return desired;
  let params: URLSearchParams;
  try {
    params = new URL(scriptURL).searchParams;
  } catch {
    return desired;
  }
  const merged: Partial<Worker> = { ...desired };
  if (!merged.owner && params.get("o")) merged.owner = params.get("o")!;
  if (!merged.name && params.get("n")) merged.name = params.get("n")!;
  if (!merged.body && params.get("b")) merged.body = params.get("b")!;
  if (merged.pwa === undefined && params.get("pwa") === "1") {
    merged.pwa = true;
    if (!merged.slug && params.get("s")) merged.slug = params.get("s")!;
  }
  return merged;
}

export function scriptUrlOf(registration: ServiceWorkerRegistration | undefined): string | null {
  const worker = registration?.installing ?? registration?.waiting ?? registration?.active;
  return worker?.scriptURL ?? null;
}

/** Register the unified worker, preserving the half this caller does not own. */
export async function registerWorker(desired: Partial<Worker>): Promise<ServiceWorkerRegistration> {
  const existing = await navigator.serviceWorker.getRegistration("/");
  return navigator.serviceWorker.register(workerUrl(mergedWorker(desired, scriptUrlOf(existing))), {
    scope: "/",
    updateViaCache: "none",
  });
}

export function ownerOf(registration: ServiceWorkerRegistration): string | null {
  const scriptURL = scriptUrlOf(registration);
  return scriptURL ? new URL(scriptURL).searchParams.get("o") : null;
}

export function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const raw = atob(base64url.replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

export function sameKey(current: ArrayBuffer | null | undefined, publicKey: string): boolean {
  if (!current) return false;
  const a = new Uint8Array(current);
  const b = keyBytes(publicKey);
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

export function phoneKeys(sub: PushSubscription): PhoneKeys | null {
  const { endpoint, keys } = sub.toJSON();
  return endpoint && keys?.p256dh && keys.auth ? { endpoint, p256dh: keys.p256dh, auth: keys.auth } : null;
}

export function pushSupported(): boolean {
  return typeof navigator !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

/** iPhone and iPad have push only in an app added to the Home Screen (iPadOS calls itself a Mac). */
export function needsHomeScreen(nav: { userAgent: string; platform: string; maxTouchPoints: number; standalone?: boolean }, standaloneDisplay: boolean): boolean {
  const apple = /iPhone|iPad|iPod/.test(nav.userAgent) || (nav.platform === "MacIntel" && nav.maxTouchPoints > 1);
  return apple && !nav.standalone && !standaloneDisplay;
}

async function current(): Promise<{ registration?: ServiceWorkerRegistration; sub: PushSubscription | null }> {
  const registration = await navigator.serviceWorker.getRegistration("/");
  return { registration, sub: registration ? await registration.pushManager.getSubscription() : null };
}

export async function phoneState(owner: string): Promise<PhoneState> {
  if (needsHomeScreen(navigator, window.matchMedia("(display-mode: standalone)").matches)) return "ios";
  if (!pushSupported()) return "unsupported";
  if (Notification.permission === "denied") return "blocked";
  const { registration, sub } = await current();
  return sub && Notification.permission === "granted" && ownerOf(registration!) === owner ? "on" : "off";
}

async function subscribe(worker: Worker, publicKey: string): Promise<PushSubscription> {
  await registerWorker(worker);
  const registration = await navigator.serviceWorker.ready;
  // Registering a changed worker address (e.g. the login page's shell worker
  // becoming this login's alerts worker) installs a new worker that claims
  // the page on activation; a save POST sent during that claim can fail at
  // the network level, so the first "Turn on" tap errored and only a retry
  // worked. Wait for the pending worker to settle before subscribing.
  const pending = registration.installing ?? registration.waiting;
  if (pending && pending.state !== "activated" && pending.state !== "redundant") {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 5000);
      pending.addEventListener("statechange", () => {
        if (pending.state === "activated" || pending.state === "redundant") {
          clearTimeout(timer);
          resolve();
        }
      });
    });
  }
  return registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
}

/**
 * Turn alerts on for this login. Call it straight from a tap: the browser asks for permission first.
 * Another login's subscription (or one made with an old key) is dropped before subscribing.
 */
export async function turnOn(worker: Worker, publicKey: string): Promise<{ kind: "ok"; phone: PhoneKeys } | { kind: "blocked" | "dismissed" | "failed" }> {
  try {
    document.cookie = `${LEAVING_COOKIE}=; Max-Age=0; Path=/; SameSite=Lax`; // a tap on "Turn on" is newer
    const permission = await Notification.requestPermission();
    if (permission !== "granted") return { kind: permission === "denied" ? "blocked" : "dismissed" };
    const { registration, sub } = await current();
    if (sub && (ownerOf(registration!) !== worker.owner || !sameKey(sub.options.applicationServerKey, publicKey))) await sub.unsubscribe();
    const phone = phoneKeys(await subscribe(worker, publicKey));
    return phone ? { kind: "ok", phone } : { kind: "failed" };
  } catch {
    return { kind: "failed" };
  }
}

/**
 * On every app load: tell the server about this phone again. A subscription that belongs to another
 * login is removed, never taken over; one made with an old server key is made again.
 */
export async function syncPhone(worker: Worker, publicKey: string, save: (phone: PhoneKeys) => Promise<unknown>): Promise<void> {
  if (!pushSupported() || signingOut()) return;
  const { registration, sub } = await current();
  if (!sub) return;
  if (ownerOf(registration!) !== worker.owner) {
    await clearShown(registration);
    await sub.unsubscribe();
    return;
  }
  if (Notification.permission !== "granted") return;
  let live = sub;
  if (!sameKey(sub.options.applicationServerKey, publicKey)) {
    await sub.unsubscribe();
    live = await subscribe(worker, publicKey);
  } else {
    await registerWorker(worker);
  }
  const phone = phoneKeys(live);
  // A sign-out or "turn off" may have happened meanwhile: never turn that phone on again.
  if (phone && !signingOut() && (await current()).sub?.endpoint === phone.endpoint) await save(phone);
}

const within = <T>(ms: number, work: Promise<T>): Promise<T | null> =>
  Promise.race([work, new Promise<null>((resolve) => setTimeout(() => resolve(null), ms))]);

/** Alerts already on the screen name a child: they leave with the login they were for. */
async function clearShown(registration: ServiceWorkerRegistration | undefined): Promise<void> {
  try {
    for (const shown of (await registration?.getNotifications?.()) ?? []) shown.close();
  } catch {
    // Not every browser lists them; the sign-out goes on.
  }
}

/** This phone's push address, if it has one (sent with sign-in so another login's alerts stop). */
export async function currentEndpoint(): Promise<string | null> {
  if (!pushSupported()) return null;
  try {
    return (await within(2000, current()))?.sub?.endpoint ?? null;
  } catch {
    return null;
  }
}

/**
 * Stop alerts on this phone (sign-out, "turn off"). Works without the server: once the browser drops the
 * subscription the push service refuses it. Returns the old address for the server. Never throws or hangs.
 */
export async function endPhone(): Promise<string | null> {
  if (!pushSupported()) return null;
  try {
    const found = await within(2000, current());
    await within(1000, clearShown(found?.registration));
    if (!found?.sub) return null;
    const { endpoint } = found.sub;
    // Unsubscribe only, so a PWA worker keeps serving the installed app's offline shell.
    // But if unsubscribing fails, unregister even a PWA worker: a live subscription would
    // keep showing this login's child alerts on a possibly shared phone, and the shell
    // re-registers on the next parent visit. Privacy beats the offline page.
    try {
      if ((await within(3000, found.sub.unsubscribe())) !== true) await within(2000, found.registration!.unregister());
    } catch {
      await within(2000, found.registration!.unregister()); // removing the worker removes its subscription
    }
    return endpoint;
  } catch {
    return null;
  }
}
