import { afterEach, describe, expect, it, vi } from "vitest";
import { workerUrl } from "@/lib/parent/push";
import {
  DISMISS_MS,
  cleanupPwa,
  clearPhoneCaches,
  dismissalKey,
  installCardKind,
  installDismissed,
  isStandalone,
  navActive,
  navHref,
  ownerSchoolKey,
  registerPwa,
} from "@/lib/parent/pwa";
import { parentPwaEnabled } from "@/lib/parent/pwa-flags";
import type { ShellTenant } from "@/lib/tenant-map";

const school = (flags: string[]) => ({ feature_flags: flags }) as ShellTenant;

describe("flag gate", () => {
  it("needs parent_pwa and parent_portal together", () => {
    expect(parentPwaEnabled(school(["parent_pwa", "parent_portal"]))).toBe(true);
    expect(parentPwaEnabled(school(["parent_pwa"]))).toBe(false);
    expect(parentPwaEnabled(school(["parent_portal"]))).toBe(false);
    expect(parentPwaEnabled(school([]))).toBe(false);
  });
});

describe("bottom nav helpers", () => {
  it("home matches exactly, sections stay lit on sub-pages", () => {
    expect(navActive("/parent", "/parent")).toBe(true);
    expect(navActive("/parent", "/parent/fees")).toBe(false);
    expect(navActive("/parent/fees", "/parent/fees")).toBe(true);
    expect(navActive("/parent/fees", "/parent/fees/challan-1")).toBe(true);
    expect(navActive("/parent/attendance", "/parent/attendance/leave")).toBe(true);
    expect(navActive("/parent/announcements", "/parent/more")).toBe(false);
    expect(navActive("/parent/more", "/parent/more")).toBe(true);
  });

  it("carries the chosen child into every link", () => {
    expect(navHref("/parent/fees", "child", "abc-1")).toBe("/parent/fees?child=abc-1");
    expect(navHref("/parent/fees", "child", null)).toBe("/parent/fees");
    expect(navHref("/parent/fees", undefined, "abc-1")).toBe("/parent/fees");
  });
});

describe("install card decisions", () => {
  const now = 1_800_000_000_000;
  it("dismissal lasts 30 days, then the card may return", () => {
    expect(installDismissed(String(now - DISMISS_MS + 1), now)).toBe(true);
    expect(installDismissed(String(now - DISMISS_MS), now)).toBe(false);
    expect(installDismissed(null, now)).toBe(false);
    expect(installDismissed("not-a-time", now)).toBe(false);
    expect(installDismissed(String(now + 1000), now)).toBe(false); // clock moved: not trusted
  });

  it("standalone detection covers display-mode and iOS navigator.standalone", () => {
    expect(isStandalone({}, true)).toBe(true);
    expect(isStandalone({ standalone: true }, false)).toBe(true);
    expect(isStandalone({ standalone: false }, false)).toBe(false);
  });

  it("prompt wins, iOS gets steps, installed/dismissed/other browsers get nothing", () => {
    const base = { standalone: false, dismissed: false, hasPrompt: false, iosNeedsHomeScreen: false };
    expect(installCardKind({ ...base, hasPrompt: true })).toBe("prompt");
    expect(installCardKind({ ...base, iosNeedsHomeScreen: true })).toBe("ios");
    expect(installCardKind(base)).toBeNull();
    expect(installCardKind({ ...base, hasPrompt: true, standalone: true })).toBeNull();
    expect(installCardKind({ ...base, iosNeedsHomeScreen: true, dismissed: true })).toBeNull();
  });
});

/** A phone with one worker registration, fake caches and localStorage. */
function phone({ script, subscribed = false }: { script?: string; subscribed?: boolean }) {
  const log: string[] = [];
  let scriptURL = script ? `https://school.test${script}` : "";
  const cacheNames = new Set(["fss-shell-v2-al-noor", "fss-shell-v2-city-grammar", "other-cache"]);
  const store = new Map<string, string>([[dismissalKey("al-noor"), "123"]]);
  const registration = {
    get active() {
      return scriptURL ? { scriptURL } : null;
    },
    installing: null,
    waiting: null,
    unregister: async () => (log.push("unregister"), (scriptURL = ""), true),
    getNotifications: async () => [{ close: () => log.push("closeShown") }],
    pushManager: {
      getSubscription: async () =>
        subscribed ? { endpoint: "https://fcm.example/1", unsubscribe: async () => (log.push("unsubscribe"), true) } : null,
    },
  };
  vi.stubGlobal("navigator", {
    serviceWorker: {
      getRegistration: async () => (scriptURL ? registration : undefined),
      register: async (url: string) => {
        log.push(`register:${url}`);
        scriptURL = `https://school.test${url}`;
        return registration;
      },
    },
  });
  vi.stubGlobal("caches", {
    keys: async () => [...cacheNames],
    delete: async (name: string) => cacheNames.delete(name),
  });
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    },
  });
  return { log, cacheNames, store, scriptURL: () => scriptURL };
}

afterEach(() => vi.unstubAllGlobals());

describe("shell lifecycle", () => {
  const alerts = { owner: "al-noor:a", name: "Al Noor", body: "Open the app" };

  it("registering the shell keeps this login's alerts owner already on the phone", async () => {
    const p = phone({ script: workerUrl(alerts), subscribed: true });
    await registerPwa("al-noor", "al-noor:a");
    expect(p.scriptURL()).toContain("pwa=1");
    expect(p.scriptURL()).toContain("s=al-noor");
    expect(p.scriptURL()).toContain("o=al-noor%3Aa");
    expect(p.log).not.toContain("unsubscribe");
  });

  it("registering the shell never takes over another login's subscription", async () => {
    const p = phone({ script: workerUrl(alerts), subscribed: true });
    await registerPwa("al-noor", "al-noor:b");
    expect(p.log).toContain("closeShown");
    expect(p.log).toContain("unsubscribe");
    expect(p.log).toContain("unregister");
    expect(p.scriptURL()).toContain("pwa=1");
    expect(p.scriptURL()).not.toContain("o="); // shell only: alerts need their own tap
  });

  it("registering the shell drops another school's subscription on a shared origin", async () => {
    const p = phone({ script: workerUrl({ owner: "city-grammar:a", name: "City", body: "Open", slug: "city-grammar", pwa: true }), subscribed: true });
    await registerPwa("al-noor", "al-noor:a");
    expect(p.log).toContain("unsubscribe");
    expect(p.scriptURL()).toContain("s=al-noor");
    expect(p.scriptURL()).not.toContain("city-grammar");
  });

  it("flag off with a live subscription: shell caches go, worker re-registers push-only", async () => {
    const p = phone({ script: workerUrl({ ...alerts, slug: "al-noor", pwa: true }), subscribed: true });
    await cleanupPwa("al-noor", "al-noor:a");
    expect([...p.cacheNames].sort()).toEqual(["fss-shell-v2-city-grammar", "other-cache"]);
    expect(p.scriptURL()).not.toContain("pwa=1");
    expect(p.scriptURL()).toContain("o=al-noor%3Aa");
    expect(p.log).not.toContain("unregister");
  });

  it("flag off with no subscription: worker unregisters, shell caches go", async () => {
    const p = phone({ script: workerUrl({ slug: "al-noor", pwa: true }) });
    await cleanupPwa("al-noor", "al-noor:a");
    expect([...p.cacheNames].sort()).toEqual(["fss-shell-v2-city-grammar", "other-cache"]);
    expect(p.log).toEqual(["unregister"]);
  });

  it("flag off on a phone that never had the shell: registration untouched", async () => {
    const p = phone({ script: workerUrl(alerts), subscribed: true });
    await cleanupPwa("al-noor", "al-noor:a");
    expect(p.log).toEqual([]);
    expect(p.scriptURL()).toContain("o=al-noor%3Aa");
  });

  it("flag off leaves another school's worker and shell alone (shared origin)", async () => {
    const p = phone({
      script: workerUrl({ owner: "city-grammar:a", name: "City", body: "Open", slug: "city-grammar", pwa: true }),
      subscribed: true,
    });
    await cleanupPwa("al-noor", "al-noor:a");
    expect(p.log).toEqual([]);
    expect(p.scriptURL()).toContain("pwa=1");
    expect([...p.cacheNames].sort()).toEqual(["fss-shell-v2-city-grammar", "other-cache"]); // only al-noor's shell went
  });

  it("flag off drops a foreign login's subscription instead of preserving it push-only", async () => {
    const p = phone({ script: workerUrl({ ...alerts, slug: "al-noor", pwa: true }), subscribed: true });
    await cleanupPwa("al-noor", "al-noor:b");
    expect(p.log).toContain("unsubscribe");
    expect(p.log).toContain("unregister");
    expect(p.scriptURL()).toBe("");
  });

  it("ownerSchoolKey reads the slug, or the hostname on a school domain", () => {
    expect(ownerSchoolKey("al-noor:u1")).toBe("al-noor");
    expect(ownerSchoolKey("host:portal.fatimaschool.com:u1")).toBe("portal.fatimaschool.com");
    expect(ownerSchoolKey("host:fatimaschool.fslms.com:u1")).toBe("fatimaschool.fslms.com");
    expect(ownerSchoolKey(null)).toBeNull();
    expect(ownerSchoolKey(undefined)).toBeNull();
    expect(ownerSchoolKey("")).toBeNull();
  });

  it("sign-out on a school domain keeps that hostname's shell, clears the rest", async () => {
    const p = phone({ script: workerUrl({ ...alerts, slug: "portal.fatimaschool.com", pwa: true }), subscribed: true });
    p.cacheNames.add("fss-shell-v2-portal.fatimaschool.com");
    await clearPhoneCaches(ownerSchoolKey("host:portal.fatimaschool.com:u1"));
    expect([...p.cacheNames]).toEqual(["fss-shell-v2-portal.fatimaschool.com"]);
  });

  it("sign-out clears non-shell and other schools' caches and the dismissal, keeps own shell", async () => {
    const p = phone({ script: workerUrl({ ...alerts, slug: "al-noor", pwa: true }), subscribed: true });
    await clearPhoneCaches("al-noor");
    expect([...p.cacheNames]).toEqual(["fss-shell-v2-al-noor"]);
    expect(p.store.has(dismissalKey("al-noor"))).toBe(false);
  });
});
