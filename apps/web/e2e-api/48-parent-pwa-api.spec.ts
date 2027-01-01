import { execSync } from "node:child_process";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// M5: parent PWA (flag parent_pwa on top of parent_portal, pilot al-noor) at
// 360px: flag off = pill nav, no bottom nav, no install card, no worker, no
// caches; pilot on = bottom nav (child carried across sections, aria-current,
// desktop sidebar unchanged), branded manifest, worker registered pwa=1 with
// a shell cache holding allowlisted public assets only, install card
// (Chromium prompt + iOS steps, 30-day dismissal), offline reload = branded
// offline page with no child data, banner while open, recovery online,
// sign-out keeps only the public shell; flag off again cleans the phone
// (caches deleted, worker unregistered, pill nav back).
// Turns the flag on/off on al-noor only and restores it off with 0 pilots:
// throwaway database only. QA_PSQL = a psql command, as in spec 47.

const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PSQL = process.env.QA_PSQL ?? "";
const S = "al-noor";

test.skip(!PSQL, "needs a throwaway database (QA_PSQL set)");
test.describe.configure({ mode: "serial", timeout: 180_000 });

let api: APIRequestContext;
let child: { id: string; name: string } | null = null;

async function raw(method: string, path: string, data?: unknown, token = "", school = S) {
  return api.fetch(`${API}/api/v1${path}`, {
    method,
    data,
    headers: { "X-Tenant": school, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
}
const token = async (username: string, password = PW, school = S) =>
  (await (await raw("POST", "/auth/login", { username, password }, "", school)).json())
    .access_token as string;
const sql = (statement: string) =>
  execSync(`${PSQL} -v ON_ERROR_STOP=1 -tA`, {
    input: `SET app.user_id = '00000000-0000-0000-0000-000000000000';\nSELECT set_config('app.tenant_id', id::text, false) FROM tenants WHERE slug = '${S}';\n${statement}`,
  }).toString();
const flag = (on: boolean) =>
  sql(
    on
      ? `UPDATE feature_flags SET stage = 'pilot' WHERE key = 'parent_pwa' AND stage = 'off';` +
          `INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, 'parent_pwa' ON CONFLICT DO NOTHING;`
      : `DELETE FROM feature_flag_tenants WHERE flag_key = 'parent_pwa' AND tenant_id = current_setting('app.tenant_id')::uuid;` +
          `UPDATE feature_flags SET stage = 'off' WHERE key = 'parent_pwa' AND NOT EXISTS (SELECT 1 FROM feature_flag_tenants WHERE flag_key = 'parent_pwa');`,
  );
const tenantFlags = async (school = S) =>
  ((await (await raw("GET", "/tenant", undefined, "", school)).json()).feature_flags ?? []) as string[];

test.beforeAll(async ({ playwright }) => {
  api = await playwright.request.newContext();
  flag(false);
  const parent = await token("parent");
  const children = (await (await raw("GET", "/parent/children", undefined, parent)).json()) as {
    id: string; first_name: string; last_name: string | null;
  }[];
  expect(children.length, "seeded parent has a child").toBeGreaterThanOrEqual(1);
  child = {
    id: children[0]!.id,
    name: [children[0]!.first_name, children[0]!.last_name].filter(Boolean).join(" "),
  };
});

test.afterAll(async () => {
  flag(false);
  await api.dispose();
});

async function signIn(page: Page, username = "parent") {
  await page.context().clearCookies();
  await page.goto(`/login?school=${S}`);
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(PW);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/parent$/, { timeout: 30_000 });
}
const noSideScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), page.url()).toBe(true);
const bottomNav = (page: Page) => page.getByTestId("parent-bottom-nav");
const phoneState = (page: Page) =>
  page.evaluate(async () => {
    const regs = "serviceWorker" in navigator ? await navigator.serviceWorker.getRegistrations() : [];
    const cachesOut: Record<string, string[]> = {};
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      cachesOut[name] = (await cache.keys()).map((r) => new URL(r.url).pathname + new URL(r.url).search);
    }
    return {
      workers: regs.map((r) => (r.active ?? r.installing ?? r.waiting)?.scriptURL ?? ""),
      caches: cachesOut,
      dismissal: localStorage.getItem("fss_pwa_install_dismissed:al-noor"),
    };
  });
async function waitShell(page: Page) {
  await expect
    .poll(async () => Object.keys((await phoneState(page)).caches), { timeout: 30_000 })
    .toContain("fss-shell-v1-al-noor");
}

test("flag off: pill nav, no bottom nav, no install card, no worker, no caches", async ({ page }) => {
  flag(false);
  expect(await tenantFlags()).not.toContain("parent_pwa");
  expect(await tenantFlags()).toContain("parent_portal");

  await signIn(page);
  await page.goto(`/parent?child=${child!.id}`);
  await expect(page.getByRole("link", { name: "Attendance" }).first()).toBeVisible({ timeout: 30_000 });
  await expect(bottomNav(page)).toHaveCount(0);
  await expect(page.getByTestId("install-card")).toHaveCount(0);
  await expect(page.getByTestId("offline-banner")).toHaveCount(0);
  await noSideScroll(page);
  const state = await phoneState(page);
  expect(state.workers).toEqual([]);
  expect(Object.keys(state.caches)).toEqual([]);
});

test("pilot on: bottom nav keeps the child, branded manifest, shell cache allowlist only", async ({ page }) => {
  flag(true);
  expect(await tenantFlags()).toContain("parent_pwa");
  expect(await tenantFlags("city-grammar")).not.toContain("parent_pwa");

  await signIn(page);
  await page.goto(`/parent?child=${child!.id}`);
  await expect(bottomNav(page)).toBeVisible({ timeout: 30_000 });
  for (const label of ["Home", "Attendance", "Fees", "More"])
    await expect(bottomNav(page).getByRole("link", { name: label })).toBeVisible();
  await expect(bottomNav(page).getByRole("link", { name: "Home" })).toHaveAttribute("aria-current", "page");
  await noSideScroll(page);

  await bottomNav(page).getByRole("link", { name: "Fees" }).click();
  await expect(page).toHaveURL(new RegExp(`/parent/fees\\?child=${child!.id}$`), { timeout: 30_000 });
  await expect(bottomNav(page).getByRole("link", { name: "Fees" })).toHaveAttribute("aria-current", "page");
  await bottomNav(page).getByRole("link", { name: "Attendance" }).click();
  await expect(page).toHaveURL(new RegExp(`/parent/attendance\\?child=${child!.id}$`), { timeout: 30_000 });
  await expect(bottomNav(page).getByRole("link", { name: "Attendance" })).toHaveAttribute("aria-current", "page");
  await noSideScroll(page);

  // Branded manifest: the school's own name, short name, theme and icons.
  const manifest = await page.evaluate(async () => (await fetch("/manifest/al-noor")).json());
  expect(manifest.name).toBe("Al-Noor Public School");
  expect(manifest.short_name).toBe("Al-Noor Public School");
  expect(manifest.theme_color).toBe("#15803d");
  expect(manifest.display).toBe("standalone");
  expect(manifest.lang).toBe("en");
  expect(manifest.icons.map((i: { sizes: string }) => i.sizes)).toContain("192x192");
  expect(manifest.icons.map((i: { sizes: string }) => i.sizes)).toContain("512x512");
  expect(manifest.icons.filter((i: { purpose: string }) => i.purpose === "maskable")).toHaveLength(2);

  // Worker carries pwa=1 + slug; the shell cache holds public assets only.
  await waitShell(page);
  const state = await phoneState(page);
  expect(state.workers).toHaveLength(1);
  expect(state.workers[0]).toContain("pwa=1");
  expect(state.workers[0]).toContain("s=al-noor");
  expect(Object.keys(state.caches)).toEqual(["fss-shell-v1-al-noor"]);
  for (const path of state.caches["fss-shell-v1-al-noor"]!) {
    expect(
      path.startsWith("/offline") ||
        path.startsWith("/manifest/al-noor") ||
        path.startsWith("/_next/static/"),
      `cached path is allowlisted: ${path}`,
    ).toBe(true);
    expect(path).not.toContain("/parent");
    expect(path).not.toContain("/api/");
  }
  expect(state.caches["fss-shell-v1-al-noor"]!.some((p) => p.startsWith("/offline"))).toBe(true);

  // Desktop: sidebar unchanged, bottom bar hidden.
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/parent?child=${child!.id}`);
  await expect(page.getByRole("link", { name: "Attendance" }).first()).toBeVisible({ timeout: 30_000 });
  await expect(bottomNav(page)).toBeHidden();
});

test("pilot on: install card from the Chromium prompt, dismissal stored", async ({ page }) => {
  flag(true);
  await signIn(page);
  await page.goto(`/parent?child=${child!.id}`);
  await expect(bottomNav(page)).toBeVisible({ timeout: 30_000 });
  // Headless Chromium does not offer a real install prompt; fire the same
  // event the browser would, with the prompt surface stubbed.
  await page.evaluate(() => {
    const event = new Event("beforeinstallprompt") as Event & {
      prompt: () => Promise<void>;
      userChoice: Promise<{ outcome: string }>;
    };
    event.prompt = async () => {};
    event.userChoice = Promise.resolve({ outcome: "dismissed" });
    window.dispatchEvent(event);
  });
  const card = page.getByTestId("install-card");
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(card).toContainText("Install the Al-Noor Public School app");
  await expect(card.getByRole("button", { name: "Install app" })).toBeVisible();
  await noSideScroll(page);

  await card.getByRole("button", { name: "Not now" }).click();
  await expect(card).toHaveCount(0);
  expect((await phoneState(page)).dismissal).toBeTruthy();
  await page.reload();
  await expect(bottomNav(page)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("install-card")).toHaveCount(0);
});

test("pilot on: iOS Safari gets Share to Add to Home Screen steps", async ({ browser }) => {
  flag(true);
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
  });
  const page = await context.newPage();
  const base = test.info().project.use.baseURL as string;
  await page.goto(`${base}/login?school=${S}`);
  await page.getByLabel("Username").fill("parent");
  await page.getByLabel("Password", { exact: true }).fill(PW);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/parent$/, { timeout: 30_000 });
  const card = page.getByTestId("install-card");
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(card).toContainText("Tap the Share button in Safari.");
  await expect(card).toContainText("Choose Add to Home Screen.");
  await expect(card.getByRole("button", { name: "Install app" })).toHaveCount(0);
  await card.getByRole("button", { name: "Not now" }).click();
  await expect(card).toHaveCount(0);
  await context.close();
});

test("pilot on: offline reload shows the branded offline page, banner while open, recovery", async ({ page }) => {
  flag(true);
  await signIn(page);
  await page.goto(`/parent?child=${child!.id}`);
  await expect(bottomNav(page)).toBeVisible({ timeout: 30_000 });
  await waitShell(page);
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));

  // Connection drops while the app is open: banner, no stale data claim.
  await page.context().setOffline(true);
  await expect(page.getByTestId("offline-banner")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("offline-banner")).toContainText("You are offline");

  // Reload offline: branded offline page, and no child data on it.
  await page.reload();
  await expect(page.getByText("You are offline")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("body")).toContainText("Al-Noor");
  await expect(page.locator("body")).not.toContainText(child!.name);
  await expect(page.getByRole("link", { name: "Try again" })).toBeVisible();
  await noSideScroll(page);

  // Back online: the parent app loads again.
  await page.context().setOffline(false);
  await page.getByRole("link", { name: "Try again" }).click();
  await expect(bottomNav(page)).toBeVisible({ timeout: 30_000 });
});

test("pilot on: sign-out keeps only the public shell, dismissal cleared", async ({ page }) => {
  flag(true);
  await signIn(page);
  await page.goto(`/parent?child=${child!.id}`);
  await expect(bottomNav(page)).toBeVisible({ timeout: 30_000 });
  await waitShell(page);
  await page.evaluate(() => {
    localStorage.setItem("fss_pwa_install_dismissed:al-noor", String(Date.now()));
  });
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login/, { timeout: 30_000 });
  const state = await phoneState(page);
  expect(Object.keys(state.caches).every((name) => /^fss-shell-v\d+-al-noor$/.test(name))).toBe(true);
  expect(state.dismissal).toBeNull();
});

test("flag off again: pill nav back, caches deleted, worker unregistered", async ({ page }) => {
  flag(true);
  await signIn(page);
  await page.goto(`/parent?child=${child!.id}`);
  await expect(bottomNav(page)).toBeVisible({ timeout: 30_000 });
  await waitShell(page);

  flag(false);
  expect(await tenantFlags()).not.toContain("parent_pwa");
  await page.reload();
  await expect(page.getByRole("link", { name: "Attendance" }).first()).toBeVisible({ timeout: 30_000 });
  await expect(bottomNav(page)).toHaveCount(0);
  await expect(page.getByTestId("install-card")).toHaveCount(0);
  await expect
    .poll(async () => Object.keys((await phoneState(page)).caches), { timeout: 30_000 })
    .toEqual([]);
  await expect.poll(async () => (await phoneState(page)).workers, { timeout: 30_000 }).toEqual([]);

  const rows = sql(
    `SELECT stage FROM feature_flags WHERE key = 'parent_pwa';` +
      `SELECT count(*) FROM feature_flag_tenants WHERE flag_key = 'parent_pwa';`,
  ).trim().split("\n").map((l) => l.trim());
  expect(rows.slice(-2)).toEqual(["off", "0"]);
});
