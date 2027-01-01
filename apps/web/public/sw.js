// Parent attendance alerts (M3) + parent PWA shell (M5). Push, notificationclick and
// pushsubscriptionchange always; the fetch handler and caches exist ONLY when registered
// with pwa=1 (flag parent_pwa on). Nothing about a child is ever kept on the phone: the
// shell cache holds the branded offline page, the manifest/icons and hashed static files.
// Chat and namaz are network-only like every parent page: message text and prayer
// records (sensitive religious data) are never cached or stored on the phone.
// Question bank is staff-only and network-only too: correct/model answers,
// papers (print + answer key included) and AI quiz drafts (draft questions
// with their answers; pasted lesson text is never stored anywhere) are never
// cached or stored on the phone;
// staff navigations are not handled here at all (see the fetch allowlist).
// Online quizzes likewise: staff drafts/results and a child's questions,
// saved answers and score are network-only (parent quiz page gets the
// branded offline page when offline, never a cached attempt; answer
// saves/submits are writes and are never touched).
// Lessons likewise: staff drafts and a child's published list are network-only
// (the parent lessons page gets the branded offline page when offline, never a
// cached list; video/PDF links are external and never fetched or stored here).
// Live classes likewise: schedules and meeting links are network-only (a
// meeting link is revealed only inside its join window and is never cached
// or stored on the phone; the parent page gets the offline page offline).
// AI tutor likewise: a child's questions/answers and staff usage are
// network-only (offline parent navigation gets the branded offline page,
// never a cached answer; asks are writes and are never touched).
// School website likewise: the public page/admissions window and the
// office inbox (parent phone numbers) are network-only; inquiry sends
// are writes and are never touched.
// School shop likewise: counter prices/stock/customer names and every
// sale/stock write are network-only, never cached or stored.
// Registered as /sw.js?o=<school>:<user>&n=<school name>&b=<fallback text>[&s=<slug>&pwa=1]
// On a school domain (platform subdomain / verified custom domain) the school
// key is the exact hostname instead of a slug: o=host:<hostname>:<user>, s=<hostname>.
// (lib/parent/push.ts builds the one address for both halves).

const params = new URL(self.location.href).searchParams;
const owner = params.get("o") || "";
// A school key is a slug on shared hosts, the exact hostname on a school
// domain. Labels only — never a slash, dot-dot or underscore that could
// escape the /manifest/<key>/ path.
const SCHOOL_KEY = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
const ownerParts = owner.split(":");
const ownerSchool = ownerParts[0] === "host" && ownerParts[1] ? ownerParts[1] : ownerParts[0] || "";
const slug = params.get("s") || ownerSchool;
const schoolIcon = (name) => (SCHOOL_KEY.test(slug) ? `/manifest/${slug}/icon/${name}` : undefined);
const SCHOOL_ICON = schoolIcon("192");
const SCHOOL_BADGE = schoolIcon("badge"); // Android status bar: a one-colour shape on a clear background
const CHILD_URL = /^\/parent\/(?:attendance|chat)\?child=[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

self.skipWaiting(); // nothing is cached, so a new version can take over at once

const isText = (v) => typeof v === "string" && v.trim() !== "";

/** The API's payload, or null when anything about it is not what we expect. */
function read(data) {
  try {
    const d = data.json();
    return d && d.v === 1 && isText(d.title) && isText(d.body) && CHILD_URL.test(d.url) ? d : null;
  } catch {
    return null;
  }
}

/** Only a file of this site; SVG does not work as a notification icon. */
function iconFor(path) {
  const ok = typeof path === "string" && /^\/(?![/\\])[^\\\s]*$/.test(path) && !/\.svg(\?|$)/i.test(path);
  return ok ? path : SCHOOL_ICON;
}

self.addEventListener("push", (event) => {
  const d = read(event.data);
  // A push must always show something (userVisibleOnly), so a bad one shows the school's plain text.
  const title = d ? d.title.slice(0, 120) : params.get("n") || "";
  const options = { body: d ? d.body.slice(0, 300) : params.get("b") || "", icon: iconFor(d && d.icon), badge: SCHOOL_BADGE, data: { url: d ? d.url : "/parent" } };
  if (d && typeof d.tag === "string" && /^(?:attendance|chat)-[0-9a-z-]{1,100}$/i.test(d.tag)) {
    options.tag = d.tag;
    options.renotify = true; // a correction replaces the earlier alert and still rings
  }
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const wanted = event.notification.data && event.notification.data.url;
  const url = new URL(typeof wanted === "string" && CHILD_URL.test(wanted) ? wanted : "/parent", self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: "window" }).then((open) => {
      const same = open.find((c) => c.url === url);
      if (!same) return self.clients.openWindow(url);
      // That window may have loaded before this mark was saved: load it again, never show the old day.
      return same
        .focus()
        .then(() => same.navigate(url))
        .catch(() => self.clients.openWindow(url));
    }),
  );
});

// The browser replaced the subscription: tell the server, which takes it only while the same login is
// still signed in on this phone.
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(
    (async () => {
      let sub = event.newSubscription || (await self.registration.pushManager.getSubscription());
      if (!sub && event.oldSubscription) sub = await self.registration.pushManager.subscribe(event.oldSubscription.options);
      if (!sub) return;
      const { endpoint, keys } = sub.toJSON();
      await fetch("/parent/alerts/phone", {
        method: "POST",
        credentials: "same-origin",
        redirect: "manual",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ owner, endpoint, p256dh: keys.p256dh, auth: keys.auth }),
      });
    })(),
  );
});

// --- PWA shell (M5), only with pwa=1 and a well-formed school key (slug, or
// the exact hostname on a school domain — the manifest/icon/offline routes
// accept the hostname back and resolve that school). Without it this
// worker is exactly the M3 alerts worker: no fetch handler, no caches.
const pwaSlug = params.get("pwa") === "1" ? params.get("s") || ownerSchool : "";
if (SCHOOL_KEY.test(pwaSlug)) {
  const SHELL_CACHE = `fss-shell-v2-${pwaSlug}`;
  const OFFLINE_URL = `/offline?school=${pwaSlug}`;
  const PRECACHE = [OFFLINE_URL, `/manifest/${pwaSlug}`, `/manifest/${pwaSlug}/icon/180?v=3&shape=maskable`, `/manifest/${pwaSlug}/icon/192?v=3&shape=circle`, `/manifest/${pwaSlug}/icon/512?v=3&shape=circle`, `/manifest/${pwaSlug}/icon/192?v=3&shape=maskable`, `/manifest/${pwaSlug}/icon/512?v=3&shape=maskable`];

  self.addEventListener("install", (event) => {
    // Best effort per file: a missing icon must not block a push-worker update. A
    // redirected answer (login/school-switch) is never stored as the shell.
    event.waitUntil(
      caches.open(SHELL_CACHE).then((cache) =>
        Promise.allSettled(
          PRECACHE.map(async (url) => {
            const response = await fetch(url);
            if (response.ok && response.status === 200 && !response.redirected) await cache.put(url, response);
          }),
        ),
      ),
    );
  });

  self.addEventListener("activate", (event) => {
    // One school's shell at a time on this origin: another school's branded page is purged.
    event.waitUntil(
      caches
        .keys()
        .then((names) => Promise.all(names.filter((name) => name.startsWith("fss-shell-") && name !== SHELL_CACHE).map((name) => caches.delete(name))))
        .then(() => self.clients.claim()),
    );
  });

  const cacheFirst = async (request) => {
    const cache = await caches.open(SHELL_CACHE);
    const hit = await cache.match(request);
    if (hit) return hit;
    const response = await fetch(request);
    // Cache only the asset itself: a redirect or an HTML answer (login page, SPA
    // fallback) stored cache-first would poison the shell until a version bump.
    const type = response.headers && response.headers.get ? response.headers.get("content-type") || "" : "";
    if (response.ok && response.status === 200 && !response.redirected && !type.includes("text/html")) {
      await cache.put(request, response.clone());
    }
    return response;
  };

  self.addEventListener("fetch", (event) => {
    const { request } = event;
    if (request.method !== "GET") return; // writes are never touched
    const url = new URL(request.url);
    if (url.origin !== self.location.origin) return;
    if (request.mode === "navigate") {
      // Parent pages and the app start only: staff/platform navigations on the same
      // phone stay network-only. Network-first; the branded offline page answers only
      // a network failure, never an HTTP error (a real server answer is shown as-is).
      const parentPage = url.pathname === "/" || url.pathname === "/parent" || url.pathname.startsWith("/parent/");
      if (!parentPage) return;
      event.respondWith(
        fetch(request).catch(async () => {
          const offline = await caches.match(OFFLINE_URL, { cacheName: SHELL_CACHE });
          if (offline) return offline;
          throw new TypeError("offline and no shell cached");
        }),
      );
      return;
    }
    // Allowlist only. Hashed static files are immutable: cache-first. The
    // manifest and icons are network-first (cache is the offline fallback):
    // cache-first there froze the old school name/icon on phones, so a
    // reinstall kept showing them. Everything else (RSC payloads, /api/*,
    // parent data, PDFs) is network-only: no respondWith, so the browser
    // fetches it exactly as it would without a worker.
    if (url.pathname.startsWith("/_next/static/")) {
      event.respondWith(cacheFirst(request));
    } else if (url.pathname === `/manifest/${pwaSlug}` || url.pathname.startsWith(`/manifest/${pwaSlug}/icon/`)) {
      event.respondWith(
        fetch(request)
          .then(async (response) => {
            const type = response.headers && response.headers.get ? response.headers.get("content-type") || "" : "";
            if (response.ok && response.status === 200 && !response.redirected && !type.includes("text/html")) {
              const cache = await caches.open(SHELL_CACHE);
              await cache.put(request, response.clone());
            }
            return response;
          })
          .catch(async () => {
            const hit = await caches.match(request, { cacheName: SHELL_CACHE });
            if (hit) return hit;
            throw new TypeError("offline and no shell cached");
          }),
      );
    }
  });
}
