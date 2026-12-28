import { createHmac } from "node:crypto";
import { execSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// Spec 61 (API mode): Super Admin domain settings + school Domains card +
// custom-host tenant picking against the real stack (migration 0045).
// Mock spec e2e/61 covers the prototype state machine; this one proves the
// wired flow: settings base/pattern/example/backfill, auto subdomain on
// school creation, custom add (pending + one-time TXT/CNAME instructions),
// verify, activate, duplicate/reserved blocked, ?school= still works on the
// shared host and cannot switch schools on a school domain, custom-host
// resolution + manifest, switch/permission gating.
// DNS: verify does a real TXT lookup in production. The QA stack stubs it:
// run the platform API with lookup_txt returning the contents of
// QA_DNS_TOKEN_FILE (this spec writes `fss-verify=<token>` there before
// Verify). Without the stub the verify step fails txt_not_found, as it
// should for a domain with no record. Custom/platform hosts are mapped to
// loopback in Chromium via host-resolver-rules (no real DNS).
// Restores prior settings (custom switch off, base restored) and deletes
// QA school/domain rows. Throwaway database only (QA_PSQL as in 59).

const PORT = process.env.PORT ?? 3200;
const WEB = `http://platform.localhost:${PORT}`;
const SCHOOL_WEB = `http://localhost:${PORT}`;
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PLAT = process.env.PLATFORM_URL ?? process.env.PLATFORM_API_URL ?? "http://127.0.0.1:8001";
const PSQL = process.env.QA_PSQL ?? "";
const DNS_TOKEN_FILE = process.env.QA_DNS_TOKEN_FILE ?? "";
const SHOTS =
  process.env.DOMAINS_SHOTS ??
  `${process.env.HOME}/workspace/AR-LMS-v2-screenshots/phase2-school-domains`;
const UI_SHOTS =
  process.env.UI_SHELL_SHOTS ?? `${process.env.HOME}/workspace/AR-LMS-v2-screenshots/ui-shell`;
const BASE = "fslms-qa.com";
const CUSTOM = "portal.qa-fatima.com";
const RUN = Date.now().toString(36);
const QA_SLUG = `qa-dom-${RUN}`;
const EMAIL = "super@fss.localhost";
const PASSWORD = "fss-dev-super-2026"; // seed fixture
const SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP"; // seed fixture TOTP secret

test.skip(!PSQL, "needs a throwaway database (QA_PSQL set)");
test.describe.configure({ mode: "serial", timeout: 300_000 });
test.use({
  launchOptions: {
    args: [
      `--host-resolver-rules=MAP ${CUSTOM} 127.0.0.1, MAP al-noor.${BASE} 127.0.0.1, MAP ${QA_SLUG}.${BASE} 127.0.0.1, MAP unknown.qa-fatima.com 127.0.0.1`,
    ],
    // Loopback-mapped school hosts must not go through a proxy from env.
    env: {
      ...process.env,
      NO_PROXY: `${process.env.NO_PROXY ?? ""},${CUSTOM},al-noor.${BASE},${QA_SLUG}.${BASE},unknown.qa-fatima.com`,
      no_proxy: `${process.env.no_proxy ?? ""},${CUSTOM},al-noor.${BASE},${QA_SLUG}.${BASE},unknown.qa-fatima.com`,
    },
  },
});

let api: APIRequestContext;
let platToken = "";
let alNoorId = "";
let qaSchoolId = "";
let customDomainId = "";
let priorSettings: Record<string, unknown> | null = null;
let page: Page;

function b32(s: string): Buffer {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const c of s) bits += A.indexOf(c).toString(2).padStart(5, "0");
  const out: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(out);
}
function totp(step = Math.floor(Date.now() / 30000)): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac("sha1", b32(SECRET)).update(msg).digest();
  const o = h[h.length - 1] & 0xf;
  return String((((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1_000_000).padStart(6, "0");
}
const freshStep = () =>
  new Promise((r) => setTimeout(r, 30000 - (Date.now() % 30000) + 600));

async function platRaw(method: string, path: string, data?: unknown, token = platToken) {
  return api.fetch(`${PLAT}/platform/v1${path}`, {
    method,
    data,
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
}
async function plat(method: string, path: string, data?: unknown) {
  const res = await platRaw(method, path, data);
  expect(res.ok(), `${method} ${path}: ${res.status()} ${await res.text()}`).toBe(true);
  return res.status() === 204 ? null : res.json();
}
const sql = (statement: string) =>
  execSync(`${PSQL} -v ON_ERROR_STOP=1 -tA`, { input: statement }).toString();
// tenant_domains deletes need the school's RLS context (owner_resolve is
// SELECT-only), so QA-row cleanup runs per school.
const sqlForSchool = (slug: string, statement: string) =>
  sql(
    `SET app.user_id = '00000000-0000-0000-0000-000000000000';` +
      `SELECT set_config('app.tenant_id', id::text, false) FROM tenants WHERE slug = '${slug}';` +
      statement,
  );
const deleteQaDomains = () => {
  sqlForSchool(
    "al-noor",
    `DELETE FROM tenant_domains WHERE host IN ('${CUSTOM}', 'al-noor.${BASE}');`,
  );
  sqlForSchool(
    "city-grammar",
    `DELETE FROM tenant_domains WHERE host = 'city-grammar.${BASE}';`,
  );
};
const settingsBody = (over: Record<string, unknown> = {}) => ({
  base_domain: null,
  subdomain_pattern: "{slug}.{base}",
  custom_domains_enabled: false,
  hosting_provider: null,
  web_host: null,
  api_host: null,
  admin_host: null,
  deployment_status: "not_configured",
  ssl_status: "not_configured",
  deployment_notes: null,
  ssl_notes: null,
  ...over,
});
const noSideScroll = async (p: Page) =>
  expect(
    await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    p.url(),
  ).toBe(true);
async function shot(p: Page, name: string, dir = SHOTS) {
  mkdirSync(dir, { recursive: true });
  await p.waitForLoadState("networkidle").catch(() => {});
  await p.screenshot({
    path: `${dir}/${name}-${(p.viewportSize()?.width ?? 0) >= 768 ? "desktop" : "360"}.png`,
    fullPage: true,
  });
}
const nav = (p: Page) =>
  p.getByRole("navigation", { name: "Main menu" }).filter({ visible: true });

test.beforeAll(async ({ playwright, browser }) => {
  test.setTimeout(120_000); // fresh TOTP step wait can take 30s on its own
  api = await playwright.request.newContext();
  await freshStep(); // a TOTP code works once; start on a fresh step
  const step = await (await platRaw("POST", "/auth/login", { email: EMAIL, password: PASSWORD }, "")).json();
  const ok = await platRaw(
    "POST",
    "/auth/totp",
    { challenge_token: step.challenge_token, code: totp() },
    "",
  );
  expect(ok.ok(), `platform login: ${ok.status()}`).toBe(true);
  platToken = (await ok.json()).access_token;
  priorSettings = await plat("GET", "/settings/domains");
  const schools = await plat("GET", "/schools?q=al-noor");
  alNoorId = (schools.items ?? schools).find((s: { slug: string }) => s.slug === "al-noor").id;
  // Clean any leftovers from an earlier aborted run of this spec.
  deleteQaDomains();
  page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
});

test.afterAll(async () => {
  try {
    // Custom switch off + base restored first, then QA rows out.
    if (priorSettings) {
      const restore = settingsBody({
        base_domain: priorSettings.base_domain ?? null,
        subdomain_pattern: priorSettings.subdomain_pattern ?? "{slug}.{base}",
        custom_domains_enabled: false,
        hosting_provider: priorSettings.hosting_provider ?? null,
        web_host: priorSettings.web_host ?? null,
        api_host: priorSettings.api_host ?? null,
        admin_host: priorSettings.admin_host ?? null,
        deployment_status: priorSettings.deployment_status ?? "not_configured",
        ssl_status: priorSettings.ssl_status ?? "not_configured",
        deployment_notes: priorSettings.deployment_notes ?? null,
        ssl_notes: priorSettings.ssl_notes ?? null,
      });
      await platRaw("PUT", "/settings/domains", restore);
    }
    deleteQaDomains();
    if (qaSchoolId) {
      // Delete the QA school's rows table by table (FK order via retries),
      // then the tenant itself: 0 QA rows left on the throwaway DB.
      sql(`
        DO $$
        DECLARE r record; i int;
        BEGIN
          PERFORM set_config('app.tenant_id', '${qaSchoolId}', false);
          PERFORM set_config('app.user_id', '00000000-0000-0000-0000-000000000000', false);
          FOR i IN 1..12 LOOP
            FOR r IN SELECT table_name FROM information_schema.columns
                     WHERE table_schema = 'public' AND column_name = 'tenant_id' LOOP
              BEGIN
                EXECUTE format('DELETE FROM %I WHERE tenant_id = $1', r.table_name)
                  USING '${qaSchoolId}'::uuid;
              EXCEPTION WHEN foreign_key_violation THEN NULL;
              END;
            END LOOP;
          END LOOP;
          DELETE FROM tenants WHERE id = '${qaSchoolId}';
        END $$;`);
    }
  } finally {
    await page?.context().close().catch(() => {});
    await api.dispose();
  }
});

test("gating: settings/domains need Super Admin; custom add blocked while switch off", async () => {
  expect((await platRaw("GET", "/settings/domains", undefined, "")).status()).toBe(401);
  expect((await platRaw("PUT", "/settings/domains", settingsBody(), "")).status()).toBe(401);
  // School admin token is not a platform token.
  const schoolLogin = await api.post(`${API}/api/v1/auth/login`, {
    headers: { "X-Tenant": "al-noor" },
    data: { username: "admin", password: "fss-dev-pass-2026" },
  });
  const schoolToken = (await schoolLogin.json()).access_token;
  expect((await platRaw("GET", "/settings/domains", undefined, schoolToken)).status()).toBe(401);

  const firstSave = await plat(
    "PUT",
    "/settings/domains",
    settingsBody({ base_domain: BASE }),
  );
  expect(firstSave.backfilled_domains).toBeGreaterThanOrEqual(1);
  const blocked = await platRaw("POST", `/schools/${alNoorId}/domains/custom`, { host: CUSTOM });
  expect(blocked.status(), await blocked.text()).toBe(403);
});

test("settings: base/pattern/example/backfill via API; reserved + duplicate blocked", async () => {
  const saved = await plat(
    "PUT",
    "/settings/domains",
    settingsBody({ base_domain: BASE, custom_domains_enabled: true }),
  );
  expect(saved.base_domain).toBe(BASE);
  expect(saved.example_school_host).toBe(`fatimaschool.${BASE}`);
  expect(saved.wildcard_host).toBe(`*.${BASE}`);
  expect(saved.base_domain_source).toBe("settings");
  expect(saved.backfilled_domains).toBe(0); // already backfilled: idempotent

  const list = await plat("GET", `/schools/${alNoorId}/domains`);
  const sub = list.items.find((d: { host: string }) => d.host === `al-noor.${BASE}`);
  expect(sub, "backfilled platform subdomain").toBeTruthy();
  expect(sub.kind).toBe("platform_subdomain");
  expect(sub.status).toBe("active");
  expect(list.platform_subdomain_host).toBe(`al-noor.${BASE}`);

  // Reserved / platform-namespace / shared-hosting hosts refused.
  for (const host of [`other.${BASE}`, "portal.vercel.app", "vercel.app", "co.uk", "127.0.0.1"]) {
    const res = await platRaw("POST", `/schools/${alNoorId}/domains/custom`, { host });
    expect(res.status(), `${host}: ${await res.text()}`).toBe(422);
  }
});

test("new school gets its platform subdomain automatically", async () => {
  const created = await plat("POST", "/schools", {
    name: `QA Domains School ${RUN}`,
    slug: QA_SLUG,
  });
  qaSchoolId = created.id ?? created.school?.id;
  expect(qaSchoolId).toBeTruthy();
  const list = await plat("GET", `/schools/${qaSchoolId}/domains`);
  const sub = list.items.find((d: { host: string }) => d.host === `${QA_SLUG}.${BASE}`);
  expect(sub, "auto platform subdomain").toBeTruthy();
  expect(sub.status).toBe("active");
  expect(sub.is_primary).toBe(true);
});

test("custom domain: pending + TXT instructions, verify (stubbed DNS), activate, duplicate blocked", async () => {
  const added = await plat("POST", `/schools/${alNoorId}/domains/custom`, { host: CUSTOM });
  customDomainId = added.domain.id;
  expect(added.domain.status).toBe("pending");
  expect(added.verification.txt_name).toBe(`_fss-verify.${CUSTOM}`);
  expect(added.verification.txt_value).toMatch(/^fss-verify=/);
  expect(added.verification.records.some((r: { type: string }) => r.type === "TXT")).toBe(true);
  expect(
    added.verification.records.some((r: { type: string }) => ["CNAME", "ALIAS"].includes(r.type)),
  ).toBe(true);

  // Duplicate across schools + pending cannot activate.
  const dup = await platRaw("POST", `/schools/${qaSchoolId}/domains/custom`, { host: CUSTOM });
  expect(dup.status(), await dup.text()).toBe(409);
  const early = await platRaw(
    "POST",
    `/schools/${alNoorId}/domains/${customDomainId}/activate`,
    {},
  );
  expect(early.status()).toBe(409);
  // Pending host does not resolve to the school.
  const pendingTenant = await api.get(`${API}/api/v1/tenant`, { headers: { Host: CUSTOM } });
  expect(pendingTenant.ok()).toBe(false);

  expect(DNS_TOKEN_FILE, "QA_DNS_TOKEN_FILE set (platform API DNS stub)").toBeTruthy();
  writeFileSync(DNS_TOKEN_FILE, added.verification.txt_value);
  const verified = await plat(
    "POST",
    `/schools/${alNoorId}/domains/${customDomainId}/verify`,
    {},
  );
  expect(verified.verified, JSON.stringify(verified)).toBe(true);
  expect(verified.domain.status).toBe("verified");

  const active = await plat(
    "POST",
    `/schools/${alNoorId}/domains/${customDomainId}/activate`,
    {},
  );
  expect(active.status).toBe("active");
  const tenant = await api.get(`${API}/api/v1/tenant`, { headers: { Host: CUSTOM } });
  expect(tenant.ok(), `custom host tenant: ${tenant.status()}`).toBe(true);
  expect((await tenant.json()).name).toContain("Al-Noor");
});

test("Super Admin shell + domains UI at desktop and 360 (screenshots)", async () => {
  test.setTimeout(180_000);
  await freshStep(); // UI login needs its own TOTP code
  await page.goto(`${WEB}/platform/login`);
  // Password eye on the Super Admin login too.
  const pwField = page.getByLabel("Password", { exact: true });
  await expect(pwField).toHaveAttribute("type", "password");
  await page.getByTestId("password-eye").filter({ visible: true }).first().click();
  await expect(pwField).toHaveAttribute("type", "text");
  await page.getByTestId("password-eye").filter({ visible: true }).first().click();
  await page.getByLabel("Email").fill(EMAIL);
  await pwField.fill(PASSWORD);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByLabel("6-digit code").fill(totp());
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(`${WEB}/platform`, { timeout: 30_000 });
  await expect(page.getByTestId("shell-sidebar")).toBeVisible();
  await nav(page).getByRole("button", { name: /Settings/ }).click();
  await expect(nav(page).getByRole("link", { name: "Domains", exact: true })).toBeVisible();
  await page.screenshot({ path: `${UI_SHOTS}/06-platform-desktop.png` });

  await nav(page).getByRole("link", { name: "Domains", exact: true }).click();
  await expect(page).toHaveURL(/\/platform\/settings\/domains$/, { timeout: 30_000 });
  await expect(page.getByRole("heading", { name: "Domain settings" })).toBeVisible();
  await expect(page.getByText(`fatimaschool.${BASE}`, { exact: true })).toBeVisible();
  await expect(page.getByText(`*.${BASE}`, { exact: true })).toBeVisible();
  await expect(page.locator('input[type="password"]')).toHaveCount(0);
  await noSideScroll(page);
  await shot(page, "01-settings");

  // Base change asks for confirmation (then cancel: API tests already saved).
  await page.getByLabel("Platform base domain").fill("fslms-qa.pk");
  await expect(page.getByText("fatimaschool.fslms-qa.pk", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Save domain settings" }).click();
  await expect(page.getByText("Change the platform base domain?")).toBeVisible();
  await shot(page, "02-settings-confirm");
  await page.getByRole("button", { name: /Cancel|Keep/ }).first().click();

  // School Domains card shows subdomain + active custom domain.
  await page.goto(`${WEB}/platform/schools/${alNoorId}`);
  await expect(page.getByRole("heading", { name: "Domains" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(`al-noor.${BASE}`, { exact: true }).first()).toBeVisible();
  const customRow = page.locator("li", { hasText: CUSTOM });
  await expect(customRow.getByText("Active", { exact: true })).toBeVisible();
  await noSideScroll(page);
  await shot(page, "03-school-domains");
  await shot(page, "04-school-domains-verified");

  // 360px: settings + card stack, no overflow, drawer nav.
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto(`${WEB}/platform/settings/domains`);
  await expect(page.getByText(`fatimaschool.${BASE}`, { exact: true })).toBeVisible({
    timeout: 30_000,
  });
  await noSideScroll(page);
  await shot(page, "01-settings");
  await page.goto(`${WEB}/platform/schools/${alNoorId}`);
  await expect(page.getByText(CUSTOM).first()).toBeVisible({ timeout: 30_000 });
  await noSideScroll(page);
  await shot(page, "03-school-domains");
  await shot(page, "05-school-domains-add-verify");
});

test("?school= still works; custom/platform hosts resolve; ?school= cannot switch on a school domain", async () => {
  const ctx = await page.context().browser()!.newContext({ viewport: { width: 360, height: 800 } });
  const p = await ctx.newPage();
  // Shared host picker unchanged.
  await p.goto(`${SCHOOL_WEB}/login?school=al-noor`);
  await expect(p.locator("body")).toContainText("Al-Noor", { timeout: 30_000 });
  await p.goto(`${SCHOOL_WEB}/login?school=city-grammar`);
  await expect(p.locator("body")).toContainText("City Grammar", { timeout: 30_000 });

  // Custom domain serves al-noor; ?school=city-grammar cannot switch it.
  await p.goto(`http://${CUSTOM}:${PORT}/login`);
  await expect(p.locator("body")).toContainText("Al-Noor", { timeout: 30_000 });
  await p.goto(`http://${CUSTOM}:${PORT}/login?school=city-grammar`);
  await expect(p.locator("body")).toContainText("Al-Noor", { timeout: 30_000 });
  await expect(p.locator("body")).not.toContainText("City Grammar School");
  await noSideScroll(p);

  // Platform subdomain resolves too; unknown host is school-not-found.
  await p.goto(`http://al-noor.${BASE}:${PORT}/login`);
  await expect(p.locator("body")).toContainText("Al-Noor", { timeout: 30_000 });
  await p.goto(`http://unknown.qa-fatima.com:${PORT}/login`);
  await expect(p.locator("body")).toContainText(/School not found|Page not found/, {
    timeout: 30_000,
  });

  // Custom-host manifest carries the hostname shell identity.
  const manifest = await api.get(`${SCHOOL_WEB}/manifest/${CUSTOM}`);
  expect(manifest.ok(), `manifest: ${manifest.status()}`).toBe(true);
  const body = await manifest.json();
  expect(JSON.stringify(body)).toContain("Al-Noor");
  await ctx.close();
});
