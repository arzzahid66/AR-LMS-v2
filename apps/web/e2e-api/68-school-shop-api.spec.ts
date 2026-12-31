import { execSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// Phase 3: school shop POS + inventory v1 (module shop + flag
// school_shop, pilot al-noor) at 360px + desktop: flag off = APIs 403 and
// no counter page; pilot on = office adds products with opening stock,
// sells at the counter (change shown, receipt saved, stock down), stocks
// in, reverses the sale with a reason (stock back), teacher gets no
// access, flag off hides again. Turns module/flag on/off on al-noor and
// creates QA rows (all deleted afterwards): throwaway database only.
// QA_PSQL = a psql command, as in spec 67.

const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PSQL = process.env.QA_PSQL ?? "";
const S = "al-noor";
const RUN = Date.now().toString(36).toUpperCase();
const NB_SKU = `QA-NB-${RUN}`;
const PEN_SKU = `QA-PEN-${RUN}`;
const SHOTS =
  process.env.SCREENSHOT_DIR ??
  `${process.env.HOME}/workspace/AR-LMS-v2-screenshots/phase3-school-shop`;
const shot = async (page: Page, name: string) => {
  mkdirSync(SHOTS, { recursive: true });
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

test.skip(!PSQL, "needs a throwaway database (QA_PSQL set)");
test.describe.configure({ mode: "serial", timeout: 240_000 });

let api: APIRequestContext;
let admin = "";
let prior = { module: null as boolean | null, stage: "off", pilot: false };

async function raw(method: string, path: string, data?: unknown, token = admin, school = S) {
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
const lastLine = (out: string) => out.trim().split("\n").pop()?.trim() ?? "";

function setPilot(on: boolean) {
  if (on) {
    sql(
      `UPDATE feature_flags SET stage = 'pilot' WHERE key = 'school_shop' AND stage = 'off';` +
        `INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, 'school_shop' ON CONFLICT DO NOTHING;` +
        `INSERT INTO tenant_modules (tenant_id, module_key, enabled) SELECT current_setting('app.tenant_id')::uuid, 'shop', true ON CONFLICT (tenant_id, module_key) DO UPDATE SET enabled = true;`,
    );
  } else {
    sql(
      `DELETE FROM feature_flag_tenants WHERE flag_key = 'school_shop' AND tenant_id = current_setting('app.tenant_id')::uuid;`,
    );
    if (prior.pilot)
      sql(
        `INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, 'school_shop' ON CONFLICT DO NOTHING;`,
      );
    sql(
      `UPDATE feature_flags SET stage = '${prior.stage}' WHERE key = 'school_shop'` +
        (prior.stage === "off"
          ? ` AND NOT EXISTS (SELECT 1 FROM feature_flag_tenants WHERE flag_key = 'school_shop')`
          : "") +
        `;`,
    );
    if (prior.module === null)
      sql(
        `DELETE FROM tenant_modules WHERE module_key = 'shop' AND tenant_id = current_setting('app.tenant_id')::uuid;`,
      );
    else
      sql(
        `UPDATE tenant_modules SET enabled = ${prior.module} WHERE module_key = 'shop' AND tenant_id = current_setting('app.tenant_id')::uuid;`,
      );
  }
}

const cleanup = () => {
  sql(
    `DELETE FROM shop_stock_movements WHERE tenant_id = current_setting('app.tenant_id')::uuid AND product_id IN (SELECT id FROM shop_products WHERE sku LIKE 'QA-%');` +
      `DELETE FROM shop_sale_items WHERE tenant_id = current_setting('app.tenant_id')::uuid AND product_id IN (SELECT id FROM shop_products WHERE sku LIKE 'QA-%');` +
      `DELETE FROM shop_sales WHERE tenant_id = current_setting('app.tenant_id')::uuid AND customer_name LIKE 'QA Customer%';` +
      `DELETE FROM shop_products WHERE tenant_id = current_setting('app.tenant_id')::uuid AND sku LIKE 'QA-%';`,
  );
};

test.beforeAll(async ({ playwright }) => {
  api = await playwright.request.newContext();
  admin = await token("admin");
  const priorModule = lastLine(sql(`SELECT enabled FROM tenant_modules WHERE module_key = 'shop';`));
  prior = {
    module: priorModule === "" ? null : priorModule === "t" || priorModule === "true",
    stage: lastLine(sql(`SELECT stage FROM feature_flags WHERE key = 'school_shop';`)) || "off",
    pilot:
      lastLine(
        sql(
          `SELECT count(*) FROM feature_flag_tenants WHERE flag_key = 'school_shop' AND tenant_id = current_setting('app.tenant_id')::uuid;`,
        ),
      ) !== "0",
  };
  setPilot(false); // start from off, whatever a previous run left
  cleanup();
  sql(`UPDATE users SET must_change_password = false WHERE tenant_id = current_setting('app.tenant_id')::uuid;`);
});

test.afterAll(async () => {
  try {
    cleanup();
  } finally {
    setPilot(false);
    await api.dispose();
  }
});

async function signIn(page: Page, username: string, password = PW) {
  await page.context().clearCookies();
  await page.goto(`/login?school=${S}`);
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/(teacher|admin\/attendance)$/, { timeout: 30_000 });
}
const noSideScroll = async (page: Page) =>
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    page.url(),
  ).toBe(true);

test("flag off: APIs 403, no counter page", async ({ page }) => {
  setPilot(false);
  expect((await raw("GET", "/shop/products")).status()).toBe(403);
  expect((await raw("GET", "/shop/summary")).status()).toBe(403);
  await signIn(page, "admin");
  await page.goto("/admin/shop");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
  await noSideScroll(page);
  await shot(page, "01-flag-off-360");
});

test("office adds products, sells at the counter, stock goes down", async ({ page }) => {
  setPilot(true);
  await signIn(page, "admin");
  const response = await page.goto("/admin/shop?tab=products");
  expect(response?.headers()["cache-control"] ?? "").toContain("no-store");
  await expect(page.getByRole("heading", { name: "School shop" })).toBeVisible({
    timeout: 30_000,
  });

  // Notebook Rs 250 x10, pen Rs 50 x2.
  await page.getByTestId("shop-product-name").fill("Notebook (200 pages) QA");
  await page.getByTestId("shop-product-sku").fill(NB_SKU);
  await page.getByTestId("shop-product-sale-price").fill("250");
  await page.getByTestId("shop-product-opening").fill("10");
  await page.getByTestId("shop-product-save").click();
  await expect(page.getByText("Notebook (200 pages) QA")).toBeVisible({ timeout: 30_000 });

  await page.goto("/admin/shop?tab=products");
  await page.getByTestId("shop-product-name").fill("Blue pen QA");
  await page.getByTestId("shop-product-sku").fill(PEN_SKU);
  await page.getByTestId("shop-product-sale-price").fill("50");
  await page.getByTestId("shop-product-opening").fill("2");
  await page.getByTestId("shop-product-save").click();
  await expect(page.getByText("Blue pen QA")).toBeVisible({ timeout: 30_000 });
  await noSideScroll(page);
  await shot(page, "02-products-360");

  // Counter: 2 notebooks + 1 pen = Rs 550, tendered Rs 1000, change Rs 450.
  await page.getByTestId("shop-tab-pos").click();
  await expect(page.getByTestId("shop-pos")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId(`shop-pos-product-${NB_SKU}`).click();
  await page.getByTestId(`shop-pos-product-${NB_SKU}`).click();
  await page.getByTestId(`shop-pos-product-${PEN_SKU}`).click();
  await expect(page.getByTestId("shop-pos-total")).toContainText("Rs 550");
  await page.getByLabel("Customer name (optional)").fill(`QA Customer ${RUN}`);
  await page.getByLabel("Class (optional)").fill("Grade 5");
  await page.getByTestId("shop-pos-tendered").fill("1000");
  await expect(page.getByTestId("shop-pos-change")).toContainText("Rs 450");
  await noSideScroll(page);
  await shot(page, "03-pos-bill-360");
  await page.getByTestId("shop-pos-sell").click();
  await expect(page.getByTestId("shop-receipt")).toContainText("Receipt SHOP-", {
    timeout: 30_000,
  });
  await expect(page.getByTestId("shop-receipt")).toContainText("Rs 550");
  await shot(page, "04-receipt-360");

  // Summary + stock reflect the sale.
  await page.goto("/admin/shop?tab=products");
  await expect(page.getByTestId("shop-summary")).toContainText("Rs 550", { timeout: 30_000 });
  const notebookRow = page.getByTestId("shop-product-row").filter({ hasText: NB_SKU });
  await expect(notebookRow).toContainText("8 in stock");
  const penRow = page.getByTestId("shop-product-row").filter({ hasText: PEN_SKU });
  await expect(penRow).toContainText("1 in stock");
});

test("stock in, reverse the sale, teacher gets no access", async ({ page }) => {
  await signIn(page, "admin");
  await page.goto("/admin/shop?tab=products");
  await page.getByTestId(`shop-stock-open-${PEN_SKU}`).click();
  await expect(page.getByTestId("shop-stock-form")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("shop-stock-qty").fill("20");
  await page.getByTestId("shop-stock-save").click();
  const penRow = page.getByTestId("shop-product-row").filter({ hasText: PEN_SKU });
  await expect(penRow).toContainText("21 in stock", { timeout: 30_000 });
  await shot(page, "05-stock-in-360");

  await page.getByTestId("shop-tab-sales").click();
  const saleRow = page.getByTestId("shop-sale-row").filter({ hasText: `QA Customer ${RUN}` });
  await expect(saleRow).toBeVisible({ timeout: 30_000 });
  await expect(saleRow).toContainText("Completed");
  await saleRow.getByRole("button", { name: "Reverse sale" }).click();
  await page.getByTestId("shop-reverse-reason").fill("Parent returned the items");
  await shot(page, "06-reverse-360");
  await page.getByTestId("shop-reverse-confirm").click();
  await expect(saleRow).toContainText("Reversed", { timeout: 30_000 });
  await expect(page.getByTestId("shop-summary")).toContainText("Rs 0");
  await page.goto("/admin/shop?tab=products");
  await expect(
    page.getByTestId("shop-product-row").filter({ hasText: NB_SKU }),
  ).toContainText("10 in stock", { timeout: 30_000 });
  await noSideScroll(page);
  await shot(page, "07-after-reverse-360");

  const teacher = await token("teacher");
  expect((await raw("GET", "/shop/products", undefined, teacher)).status()).toBe(403);
  await signIn(page, "teacher");
  await page.goto("/admin/shop");
  await expect(page.getByText("No access")).toBeVisible({ timeout: 30_000 });
  await shot(page, "08-teacher-no-access-360");
});

test("desktop counter; flag off hides again", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page, "admin");
  await page.goto("/admin/shop");
  await expect(page.getByRole("heading", { name: "School shop" })).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByTestId(`shop-pos-product-${NB_SKU}`)).toBeVisible();
  await noSideScroll(page);
  await shot(page, "09-pos-desktop-1280");
  await page.goto("/admin/shop?tab=sales");
  await expect(
    page.getByTestId("shop-sale-row").filter({ hasText: `QA Customer ${RUN}` }),
  ).toContainText("Reversed");
  await noSideScroll(page);
  await shot(page, "10-sales-desktop-1280");
  await page.setViewportSize({ width: 360, height: 800 });

  setPilot(false);
  expect((await raw("GET", "/shop/products")).status()).toBe(403);
  await page.goto("/admin/shop");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
});
