import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

// public/sw.js run against a fake worker scope.
const CODE = readFileSync(new URL("../../public/sw.js", import.meta.url), "utf8");
const CHILD = "/parent/attendance?child=0192f0a1-1111-7222-8333-444455556666";
const PAYLOAD = { v: 1, title: "Al Noor School", body: "Ali: present", icon: "/media/logo.png", url: CHILD, tag: "attendance-0192f0a1-2026-12-26", date: "2026-12-26" };

type Open = { url: string; focus: () => Promise<unknown>; navigate: (url: string) => Promise<unknown> };

type FakeResponse = {
  ok: boolean;
  status: number;
  body: string;
  redirected?: boolean;
  headers?: { get: (name: string) => string | null };
  clone: () => FakeResponse;
};
const response = (body: string, status = 200, extra: Partial<FakeResponse> = {}): FakeResponse => ({
  ok: status >= 200 && status < 300,
  status,
  body,
  ...extra,
  clone() {
    return response(body, status, extra);
  },
});

function worker(windows: Open[] = [], query = "o=al-noor%3Au1&n=Al%20Noor&b=Open%20the%20app") {
  const listeners: Record<string, (event: unknown) => void> = {};
  const showNotification = vi.fn(async () => {});
  const openWindow = vi.fn(async () => {});
  // Fake CacheStorage: name -> url -> response.
  const stores = new Map<string, Map<string, FakeResponse>>();
  const keyOf = (req: string | { url: string }) => new URL(typeof req === "string" ? req : req.url, "https://school.test").href;
  const caches = {
    open: async (name: string) => {
      if (!stores.has(name)) stores.set(name, new Map());
      const store = stores.get(name)!;
      return {
        add: async (url: string) => {
          const res = await fetchFake(url);
          if (!res.ok) throw new TypeError("bad precache");
          store.set(keyOf(url), res);
        },
        match: async (req: string | { url: string }) => store.get(keyOf(req)),
        put: async (req: string | { url: string }, res: FakeResponse) => void store.set(keyOf(req), res),
      };
    },
    keys: async () => [...stores.keys()],
    delete: async (name: string) => stores.delete(name),
    match: async (req: string | { url: string }, opts?: { cacheName?: string }) =>
      opts?.cacheName ? stores.get(opts.cacheName)?.get(keyOf(req)) : [...stores.values()].map((m) => m.get(keyOf(req))).find(Boolean),
  };
  const fetchFake = vi.fn(async (req: string | { url: string }): Promise<FakeResponse> => response(`net:${keyOf(req)}`));
  const claim = vi.fn(async () => {});
  const self = {
    location: new URL(`https://school.test/sw.js?${query}`),
    skipWaiting: vi.fn(),
    registration: { showNotification },
    clients: { matchAll: async () => windows, openWindow, claim },
    addEventListener: (type: string, run: (event: unknown) => void) => (listeners[type] = run),
  };
  runInNewContext(CODE, { self, URL, caches, fetch: fetchFake });
  const fire = async (type: string, event: Record<string, unknown>) => {
    let done: Promise<unknown> = Promise.resolve();
    listeners[type]!({ waitUntil: (p: Promise<unknown>) => (done = p), ...event });
    await done;
  };
  const push = async (payload: unknown) => {
    await fire("push", { data: { json: () => (typeof payload === "string" ? JSON.parse(payload) : payload) } });
    return showNotification.mock.lastCall as unknown as [string, Record<string, unknown>];
  };
  const click = async (url: unknown) => {
    await fire("notificationclick", { notification: { close: vi.fn(), data: { url } } });
    return openWindow.mock.lastCall as unknown as [string] | undefined;
  };
  const fetchEvent = (url: string, init: { method?: string; mode?: string } = {}) => {
    let handled: Promise<unknown> | undefined;
    listeners["fetch"]?.({
      request: { url: new URL(url, "https://school.test").href, method: init.method ?? "GET", mode: init.mode ?? "cors" },
      respondWith: (p: Promise<unknown>) => (handled = p),
      waitUntil: () => {},
    });
    return handled;
  };
  return { listeners, push, click, openWindow, fire, fetchEvent, stores, fetchFake, claim };
}

const PWA = "o=al-noor%3Au1&n=Al%20Noor&b=Open%20the%20app&s=al-noor&pwa=1";

describe("service worker", () => {
  it("without pwa=1 listens for push only: no fetch handler, no install/activate", () => {
    expect(Object.keys(worker().listeners).sort()).toEqual(["notificationclick", "push", "pushsubscriptionchange"]);
    expect(Object.keys(worker([], "s=al-noor").listeners).sort()).toEqual(["notificationclick", "push", "pushsubscriptionchange"]);
    expect(CODE).not.toMatch(/indexedDB/);
  });

  it("with pwa=1 adds the shell listeners and push still works the same", async () => {
    const w = worker([], PWA);
    expect(Object.keys(w.listeners).sort()).toEqual(["activate", "fetch", "install", "notificationclick", "push", "pushsubscriptionchange"]);
    const [title, options] = await w.push(PAYLOAD);
    expect(title).toBe("Al Noor School");
    expect(options).toMatchObject({ body: "Ali: present", data: { url: CHILD } });
  });

  it("shows the school's alert, replacing the day's earlier one", async () => {
    const [title, options] = await worker().push(PAYLOAD);
    expect(title).toBe("Al Noor School");
    expect(options).toMatchObject({ body: "Ali: present", icon: "/media/logo.png", tag: PAYLOAD.tag, renotify: true, data: { url: CHILD } });
  });

  it.each([null, "//evil.example/a.png", "https://evil.example/a.png", "/\\evil.example/a.png", "/mock/logos/al-noor.svg"])(
    "uses the school's app icon instead of %s",
    async (icon) => {
      const [, options] = await worker().push({ ...PAYLOAD, icon });
      expect(options.icon).toBe("/manifest/al-noor/icon/192");
    },
  );

  it.each(["not json", { ...PAYLOAD, v: 2 }, { ...PAYLOAD, url: "https://evil.example/" }, { ...PAYLOAD, url: "/parent/fees" }, { ...PAYLOAD, title: "" }])(
    "shows only the plain school text for a payload it does not expect (%#)",
    async (bad) => {
      const [title, options] = await worker().push(bad);
      expect(title).toBe("Al Noor");
      expect(options).toMatchObject({ body: "Open the app", data: { url: "/parent" } });
    },
  );

  it("opens that child's attendance on this site, and nothing else", async () => {
    expect((await worker().click(CHILD))![0]).toBe(`https://school.test${CHILD}`);
    for (const url of ["https://evil.example/", "//evil.example", "/admin", undefined]) {
      expect((await worker().click(url))![0]).toBe("https://school.test/parent");
    }
  });

  it("shows the generic chat alert and opens that child's messages, nothing else", async () => {
    const chat = { v: 1, title: "Al Noor School", body: "You have a new message.", url: "/parent/chat?child=0192f0a1-1111-7222-8333-444455556666", tag: "chat-0192f0a1-1111-7222-8333-444455556666" };
    const w = worker();
    const [title, options] = await w.push(chat);
    expect(title).toBe("Al Noor School");
    expect(options).toMatchObject({ body: "You have a new message.", data: { url: chat.url }, tag: chat.tag, renotify: true });
    expect((await w.click(chat.url))![0]).toBe(`https://school.test${chat.url}`);
    // Staff chat URLs and unscoped chat URLs are not this worker's to open.
    for (const url of ["/teacher/chat", "/admin/chat", "/parent/chat", "/parent/chat?child=abc", "/parent/chat/0192f0a1-1111-7222-8333-444455556666"]) {
      const [, bad] = await worker().push({ ...chat, url });
      expect(bad).toMatchObject({ body: "Open the app", data: { url: "/parent" } });
      expect((await worker().click(url))![0]).toBe("https://school.test/parent");
    }
  });

  it("carries the school's one-colour badge", async () => {
    const [, options] = await worker().push(PAYLOAD);
    expect(options.badge).toBe("/manifest/al-noor/icon/badge");
  });

  it("focuses a window already there and loads it again", async () => {
    const focus = vi.fn(async () => {});
    const navigate = vi.fn(async () => {});
    const w = worker([{ url: `https://school.test${CHILD}`, focus, navigate }]);
    await w.click(CHILD);
    expect(focus).toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith(`https://school.test${CHILD}`);
    expect(w.openWindow).not.toHaveBeenCalled();
  });

  it("opens a new window when the old one cannot be reloaded", async () => {
    const w = worker([{ url: `https://school.test${CHILD}`, focus: async () => {}, navigate: async () => Promise.reject(new TypeError()) }]);
    await w.click(CHILD);
    expect(w.openWindow).toHaveBeenCalledWith(`https://school.test${CHILD}`);
  });
});

describe("service worker shell (pwa=1)", () => {
  it("precaches only the offline page, manifest and icons for its school", async () => {
    const w = worker([], PWA);
    await w.fire("install", {});
    expect([...w.stores.keys()]).toEqual(["fss-shell-v2-al-noor"]);
    expect([...w.stores.get("fss-shell-v2-al-noor")!.keys()].sort()).toEqual([
      "https://school.test/manifest/al-noor",
      "https://school.test/manifest/al-noor/icon/180?v=3&shape=maskable",
      "https://school.test/manifest/al-noor/icon/192?v=3&shape=circle",
      "https://school.test/manifest/al-noor/icon/192?v=3&shape=maskable",
      "https://school.test/manifest/al-noor/icon/512?v=3&shape=circle",
      "https://school.test/manifest/al-noor/icon/512?v=3&shape=maskable",
      "https://school.test/offline?school=al-noor",
    ]);
  });

  it("activate purges other schools' shells, keeps its own and non-shell caches", async () => {
    const w = worker([], PWA);
    await w.fire("install", {});
    w.stores.set("fss-shell-v2-city-grammar", new Map());
    w.stores.set("fss-shell-v0-al-noor", new Map());
    w.stores.set("someone-elses", new Map());
    await w.fire("activate", {});
    expect([...w.stores.keys()].sort()).toEqual(["fss-shell-v2-al-noor", "someone-elses"]);
    expect(w.claim).toHaveBeenCalled();
  });

  it("navigation offline shows the branded offline page; online and HTTP errors pass through", async () => {
    const w = worker([], PWA);
    await w.fire("install", {});
    w.fetchFake.mockRejectedValue(new TypeError("offline"));
    for (const path of ["/parent", "/parent/fees?child=x", "/parent/chat?child=x", "/parent/chat/abc?child=x", "/parent/namaz?child=x", "/parent/lessons?child=x", "/parent/live-classes?child=x", "/parent/quizzes?child=x", "/"]) {
      const res = (await w.fetchEvent(path, { mode: "navigate" })) as FakeResponse;
      expect(res.body).toBe("net:https://school.test/offline?school=al-noor");
    }
    w.fetchFake.mockResolvedValue(response("server error", 500));
    const res = (await w.fetchEvent("/parent", { mode: "navigate" })) as FakeResponse;
    expect(res.status).toBe(500); // a real answer is never masked by the offline page
  });

  it("never touches staff navigations, RSC, API, PDFs, POSTs or other origins", async () => {
    const w = worker([], PWA);
    await w.fire("install", {});
    const untouched: [string, { method?: string; mode?: string }][] = [
      ["/admin", { mode: "navigate" }],
      ["/teacher/attendance", { mode: "navigate" }],
      ["/platform/schools", { mode: "navigate" }],
      ["/platform/settings/domains", { mode: "navigate" }],
      ["/platform/schools/abc", { mode: "navigate" }],
      ["/admin/academics?tab=teaching", { mode: "navigate" }],
      ["/platform/settings/domains", { method: "POST" }],
      ["/login", { mode: "navigate" }],
      ["/parent?_rsc=abc", {}],
      ["/parent/fees?_rsc=abc", {}],
      ["/api/v1/parent/children", {}],
      ["/parent/chat?_rsc=abc", {}],
      ["/api/v1/parent/children/abc/chat/conversations", {}],
      ["/api/v1/parent/children/abc/chat/conversations/def/messages", {}],
      ["/api/v1/chat/conversations", {}],
      ["/parent/chat/abc?child=x", { method: "POST" }],
      ["/parent/fees/pdf?challan=1", {}],
      // Namaz is sensitive religious data: page payloads, API reads and writes
      // are network-only, never shell-cached (offline nav gets the offline page).
      ["/parent/namaz?_rsc=abc", {}],
      ["/parent/namaz?child=x&period=month&_rsc=abc", {}],
      ["/api/v1/parent/children/abc/namaz", {}],
      ["/api/v1/parent/children/abc/namaz/summary", {}],
      ["/api/v1/namaz/class-summary", {}],
      ["/parent/namaz", { method: "POST" }],
      ["/parent/attendance/leave", { method: "POST" }],
      // Question bank: answers and papers are staff-only and network-only —
      // list/review/composer/print/answer-key navigations, RSC payloads, API
      // reads and every write stay untouched, so nothing is ever shell-cached.
      ["/admin/questionbank", { mode: "navigate" }],
      ["/admin/questionbank?view=review", { mode: "navigate" }],
      ["/teacher/questionbank?view=papers", { mode: "navigate" }],
      ["/admin/questionbank/papers/abc", { mode: "navigate" }],
      ["/admin/questionbank/papers/abc/print", { mode: "navigate" }],
      ["/teacher/questionbank/papers/abc/answer-key", { mode: "navigate" }],
      ["/admin/questionbank?_rsc=abc", {}],
      ["/admin/questionbank/papers/abc/answer-key?_rsc=abc", {}],
      ["/api/v1/questionbank/questions", {}],
      ["/api/v1/questionbank/papers/abc/print", {}],
      ["/api/v1/questionbank/papers/abc/answer-key", {}],
      ["/admin/questionbank", { method: "POST" }],
      ["/api/v1/questionbank/questions/abc/approve", { method: "POST" }],
      // AI quiz drafts live in the same staff area: draft questions with
      // correct/model answers, usage and every write stay untouched.
      ["/admin/questionbank?view=ai", { mode: "navigate" }],
      ["/teacher/questionbank?view=ai&astatus=all", { mode: "navigate" }],
      ["/admin/questionbank?view=ai&_rsc=abc", {}],
      ["/api/v1/questionbank/ai-drafts", {}],
      ["/api/v1/questionbank/ai-drafts/usage", {}],
      ["/admin/questionbank?view=ai", { method: "POST" }],
      ["/api/v1/questionbank/ai-drafts/generate", { method: "POST" }],
      ["/api/v1/questionbank/ai-drafts/abc/accept", { method: "POST" }],
      ["/api/v1/questionbank/ai-drafts/abc/reject", { method: "POST" }],
      // Lessons: staff drafts and a child's published list are network-only —
      // staff navigations, RSC payloads, API reads and writes stay untouched
      // (offline parent navigation gets the offline page, tested above).
      ["/admin/lessons", { mode: "navigate" }],
      ["/teacher/lessons", { mode: "navigate" }],
      ["/admin/lessons?_rsc=abc", {}],
      ["/teacher/lessons?class=x&_rsc=abc", {}],
      ["/parent/lessons?child=x&_rsc=abc", {}],
      ["/api/v1/lms/lessons", {}],
      ["/api/v1/lms/my-lessons", {}],
      ["/api/v1/parent/children/abc/lessons", {}],
      ["/admin/live-classes", { mode: "navigate" }],
      ["/teacher/live-classes", { mode: "navigate" }],
      ["/parent/live-classes?child=x&_rsc=abc", {}],
      ["/api/v1/lms/live-classes", {}],
      ["/api/v1/lms/my-live-classes", {}],
      ["/api/v1/parent/children/abc/live-classes", {}],
      ["/api/v1/parent/children/abc/live-classes/def/join", { method: "POST" }],
      ["/api/v1/lms/my-live-classes/def/join", { method: "POST" }],
      ["/api/v1/lms/live-classes/def/attendance", {}],
      ["/admin/live-classes?attendance=def", { mode: "navigate" }],
      ["/admin/live-classes", { method: "POST" }],
      ["/admin/lessons", { method: "POST" }],
      ["/api/v1/lms/lessons/abc/publish", { method: "POST" }],
      // Online quizzes: staff drafts/results and a child's questions, saved
      // answers and score are network-only — staff navigations, RSC payloads,
      // API reads and every write (start/save/submit) stay untouched
      // (offline parent navigation gets the offline page, tested above).
      ["/admin/quizzes", { mode: "navigate" }],
      ["/teacher/quizzes", { mode: "navigate" }],
      ["/admin/quizzes/abc", { mode: "navigate" }],
      ["/admin/quizzes?_rsc=abc", {}],
      ["/teacher/quizzes/abc?_rsc=abc", {}],
      ["/parent/quizzes?child=x&quiz=y&_rsc=abc", {}],
      ["/api/v1/onlineexams/quizzes", {}],
      ["/api/v1/onlineexams/quizzes/abc/attempts", {}],
      ["/api/v1/parent/children/abc/online-quizzes", {}],
      ["/api/v1/parent/children/abc/online-quizzes/def/attempt", {}],
      ["/admin/quizzes", { method: "POST" }],
      ["/api/v1/parent/children/abc/online-quizzes/def/attempt", { method: "POST" }],
      ["/api/v1/parent/children/abc/online-quizzes/def/attempt/answers", { method: "PUT" }],
      ["/api/v1/parent/children/abc/online-quizzes/def/attempt/submit", { method: "POST" }],
      // AI tutor: a child's questions/answers and staff usage are
      // network-only — staff navigations, RSC payloads, API reads and
      // every write (ask, settings switch) stay untouched.
      ["/admin/tutor", { mode: "navigate" }],
      ["/teacher/tutor", { mode: "navigate" }],
      ["/admin/tutor?_rsc=abc", {}],
      ["/parent/tutor?child=x&_rsc=abc", {}],
      ["/api/v1/aitutor/usage", {}],
      ["/api/v1/aitutor/settings", {}],
      ["/api/v1/parent/children/abc/tutor", {}],
      ["/parent/tutor", { method: "POST" }],
      ["/api/v1/parent/children/abc/tutor/ask", { method: "POST" }],
      ["/api/v1/aitutor/my-ask", { method: "POST" }],
      ["/api/v1/aitutor/settings", { method: "PATCH" }],
      // School website: public page, office inbox (parent phones) and
      // inquiry sends are network-only, never cached or stored.
      ["/school", { mode: "navigate" }],
      ["/admin/website", { mode: "navigate" }],
      ["/school?_rsc=abc", {}],
      ["/api/v1/website/public", {}],
      ["/api/v1/website/inquiries", {}],
      ["/api/v1/website/settings", {}],
      ["/school", { method: "POST" }],
      ["/api/v1/website/public/inquiries", { method: "POST" }],
      ["/api/v1/website/settings", { method: "PUT" }],
      // School shop: counter page, products/stock/sales reads and every
      // sale/stock/reverse write are network-only, never cached or stored.
      ["/admin/shop", { mode: "navigate" }],
      ["/admin/shop?_rsc=abc", {}],
      ["/api/v1/shop/products", {}],
      ["/api/v1/shop/sales", {}],
      ["/api/v1/shop/summary", {}],
      ["/admin/shop", { method: "POST" }],
      ["/api/v1/shop/sales", { method: "POST" }],
      ["/api/v1/shop/products/abc/stock", { method: "POST" }],
      ["/api/v1/shop/sales/abc/reverse", { method: "POST" }],
      ["/_next/static/chunk.js", { method: "POST" }],
      ["https://evil.example/_next/static/chunk.js", {}],
      ["/manifest/city-grammar", {}],
      ["/manifest/city-grammar/icon/192", {}],
    ];
    for (const [url, init] of untouched) expect(w.fetchEvent(url, init), url).toBeUndefined();
  });

  it("static files are cache-first; manifest/icons are network-first so name/icon changes reach phones", async () => {
    const w = worker([], PWA);
    await w.fire("install", {});
    const first = (await w.fetchEvent("/_next/static/chunks/app-abc.js")) as FakeResponse;
    expect(first.body).toContain("app-abc.js");
    w.fetchFake.mockClear();
    const second = (await w.fetchEvent("/_next/static/chunks/app-abc.js")) as FakeResponse;
    expect(second.body).toBe(first.body);
    expect(w.fetchFake).not.toHaveBeenCalled();
    // Manifest is network-first even though precached: a cached copy froze
    // the old school name/icon on phones after a reinstall.
    const manifest = (await w.fetchEvent("/manifest/al-noor")) as FakeResponse;
    expect(manifest.body).toContain("/manifest/al-noor");
    expect(w.fetchFake).toHaveBeenCalledTimes(1);
    w.fetchFake.mockRejectedValue(new TypeError("offline"));
    const offlineManifest = (await w.fetchEvent("/manifest/al-noor")) as FakeResponse;
    expect(offlineManifest.body).toContain("/manifest/al-noor"); // cache fallback
    w.fetchFake.mockResolvedValue(response("nope", 404));
    await w.fetchEvent("/_next/static/chunks/missing.js");
    w.fetchFake.mockResolvedValue(response("now here"));
    const retry = (await w.fetchEvent("/_next/static/chunks/missing.js")) as FakeResponse;
    expect(retry.body).toBe("now here");
  });

  it("never caches a redirected or HTML answer as a shell asset or precache entry", async () => {
    const w = worker([], PWA);
    w.fetchFake.mockResolvedValue(response("login", 200, { redirected: true }));
    await w.fire("install", {});
    expect(w.stores.get("fss-shell-v2-al-noor")!.size).toBe(0);
    const html = { headers: { get: () => "text/html; charset=utf-8" } };
    w.fetchFake.mockResolvedValue(response("login page", 200, html));
    await w.fetchEvent("/_next/static/chunks/app-abc.js");
    await w.fetchEvent("/manifest/al-noor");
    w.fetchFake.mockResolvedValue(response("real asset"));
    const retry = (await w.fetchEvent("/_next/static/chunks/app-abc.js")) as FakeResponse;
    expect(retry.body).toBe("real asset"); // the HTML answer was not served from cache
  });

  it("on a school domain the hostname is the shell key: precache, manifest, offline, push icon", async () => {
    // Custom domain / platform subdomain: tenant slug is the exact hostname,
    // owner is host:<hostname>:<user> (sessionOwner). The shell must still
    // register — a slug-only check silently dropped offline on school domains.
    const host = "portal.fatimaschool.com";
    const w = worker([], `o=host%3A${host}%3Au1&n=Fatima&b=Open&s=${host}&pwa=1`);
    expect(Object.keys(w.listeners).sort()).toEqual(["activate", "fetch", "install", "notificationclick", "push", "pushsubscriptionchange"]);
    await w.fire("install", {});
    expect([...w.stores.keys()]).toEqual([`fss-shell-v2-${host}`]);
    expect([...w.stores.get(`fss-shell-v2-${host}`)!.keys()].sort()).toEqual([
      `https://school.test/manifest/${host}`,
      `https://school.test/manifest/${host}/icon/180?v=3&shape=maskable`,
      `https://school.test/manifest/${host}/icon/192?v=3&shape=circle`,
      `https://school.test/manifest/${host}/icon/192?v=3&shape=maskable`,
      `https://school.test/manifest/${host}/icon/512?v=3&shape=circle`,
      `https://school.test/manifest/${host}/icon/512?v=3&shape=maskable`,
      `https://school.test/offline?school=${host}`,
    ]);
    // Another school's manifest stays network-only; own manifest is precached.
    expect(w.fetchEvent("/manifest/al-noor")).toBeUndefined();
    const manifest = (await w.fetchEvent(`/manifest/${host}`)) as FakeResponse;
    expect(manifest.body).toContain(`/manifest/${host}`);
    // Offline parent navigation answers with this school's offline page.
    w.fetchFake.mockRejectedValue(new TypeError("offline"));
    const res = (await w.fetchEvent("/parent", { mode: "navigate" })) as FakeResponse;
    expect(res.body).toBe(`net:https://school.test/offline?school=${host}`);
    // Push icon/badge come from the hostname manifest, never /manifest/host/...
    const [, options] = await w.push({ ...PAYLOAD, icon: null });
    expect(options.icon).toBe(`/manifest/${host}/icon/192`);
    expect(options.badge).toBe(`/manifest/${host}/icon/badge`);
  });

  it("push-only on a school domain still icons from the hostname; a bad key gets no shell", async () => {
    const host = "fatimaschool.fslms.com";
    const pushOnly = worker([], `o=host%3A${host}%3Au1&n=Fatima&b=Open`);
    const [, options] = await pushOnly.push({ ...PAYLOAD, icon: null });
    expect(options.icon).toBe(`/manifest/${host}/icon/192`);
    for (const bad of ["../al-noor", "a..b", "-bad.com", "bad_host.com", "al-noor/extra"]) {
      const w = worker([], `o=x%3Au1&s=${encodeURIComponent(bad)}&pwa=1`);
      expect(w.listeners["fetch"], bad).toBeUndefined();
    }
  });
});
