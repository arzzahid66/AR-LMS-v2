import { execSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// Phase 3: school website + online admissions v1 (module website + flag
// school_website, pilot al-noor) at 360px: flag off = APIs 403, public
// page unavailable, no office page; pilot on = office edits headline /
// about / contact and opens admissions, a parent with no account sends
// an inquiry from the public page (consent required), the office inbox
// moves it contacted -> converted (no student row is made), teacher
// gets no access, closing admissions hides the form. Turns module/flag
// on/off on al-noor and creates QA rows (all deleted afterwards):
// throwaway database only. QA_PSQL = a psql command, as in spec 66.

const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PSQL = process.env.QA_PSQL ?? "";
const S = "al-noor";
const RUN = Date.now().toString(36);
const PARENT = `QA Parent ${RUN}`;
const HEADLINE = `Admissions open QA ${RUN}`;
// Unique phone per run: the API allows 3 accepted inquiries per phone
// per day, and this spec is re-run against the same throwaway DB.
const PHONE_DIGITS = `0300${String(Date.now()).slice(-7)}`;
const PHONE_SHOWN = `${PHONE_DIGITS.slice(0, 4)} ${PHONE_DIGITS.slice(4)}`;
const SHOTS =
  process.env.SCREENSHOT_DIR ??
  `${process.env.HOME}/workspace/AR-LMS-v2-screenshots/phase3-school-website`;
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
      `UPDATE feature_flags SET stage = 'pilot' WHERE key = 'school_website' AND stage = 'off';` +
        `INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, 'school_website' ON CONFLICT DO NOTHING;` +
        `INSERT INTO tenant_modules (tenant_id, module_key, enabled) SELECT current_setting('app.tenant_id')::uuid, 'website', true ON CONFLICT (tenant_id, module_key) DO UPDATE SET enabled = true;`,
    );
  } else {
    sql(
      `DELETE FROM feature_flag_tenants WHERE flag_key = 'school_website' AND tenant_id = current_setting('app.tenant_id')::uuid;`,
    );
    if (prior.pilot)
      sql(
        `INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, 'school_website' ON CONFLICT DO NOTHING;`,
      );
    sql(
      `UPDATE feature_flags SET stage = '${prior.stage}' WHERE key = 'school_website'` +
        (prior.stage === "off"
          ? ` AND NOT EXISTS (SELECT 1 FROM feature_flag_tenants WHERE flag_key = 'school_website')`
          : "") +
        `;`,
    );
    if (prior.module === null)
      sql(
        `DELETE FROM tenant_modules WHERE module_key = 'website' AND tenant_id = current_setting('app.tenant_id')::uuid;`,
      );
    else
      sql(
        `UPDATE tenant_modules SET enabled = ${prior.module} WHERE module_key = 'website' AND tenant_id = current_setting('app.tenant_id')::uuid;`,
      );
  }
}

const cleanup = () => {
  sql(
    `DELETE FROM admission_inquiries WHERE tenant_id = current_setting('app.tenant_id')::uuid AND parent_name LIKE 'QA Parent %';` +
      `DELETE FROM school_website_settings WHERE tenant_id = current_setting('app.tenant_id')::uuid;`,
  );
};

test.beforeAll(async ({ playwright }) => {
  api = await playwright.request.newContext();
  admin = await token("admin");
  const priorModule = lastLine(sql(`SELECT enabled FROM tenant_modules WHERE module_key = 'website';`));
  prior = {
    module: priorModule === "" ? null : priorModule === "t" || priorModule === "true",
    stage: lastLine(sql(`SELECT stage FROM feature_flags WHERE key = 'school_website';`)) || "off",
    pilot:
      lastLine(
        sql(
          `SELECT count(*) FROM feature_flag_tenants WHERE flag_key = 'school_website' AND tenant_id = current_setting('app.tenant_id')::uuid;`,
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
  await expect(page).toHaveURL(/\/(home|teacher|admin|parent)$/, { timeout: 30_000 });
}
const noSideScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), page.url()).toBe(true);

test("flag off: APIs 403, public page unavailable, no office page", async ({ page }) => {
  setPilot(false);
  expect((await raw("GET", "/website/public", undefined, "")).status()).toBe(403);
  expect(
    (
      await raw(
        "POST",
        "/website/public/inquiries",
        { parent_name: PARENT, phone: PHONE_DIGITS, child_class: "Grade 5", consent: true },
        "",
      )
    ).status(),
  ).toBe(403);
  expect((await raw("GET", "/website/inquiries")).status()).toBe(403);

  await page.context().clearCookies();
  await page.goto(`/school?school=${S}`);
  await expect(page.getByTestId("school-unavailable")).toBeVisible({ timeout: 30_000 });
  await noSideScroll(page);
  await shot(page, "01-flag-off-public-360");

  await signIn(page, "admin");
  await page.goto("/admin/website");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
});

test("office opens admissions; parent sends an inquiry with no account", async ({ page }) => {
  setPilot(true);
  await signIn(page, "admin");
  const response = await page.goto("/admin/website");
  expect(response?.headers()["cache-control"] ?? "").toContain("no-store");
  await expect(page.getByRole("heading", { name: "School website & admissions" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("website-settings")).toContainText("Admissions closed now");
  await page.getByLabel("Headline").fill(HEADLINE);
  await page.getByLabel("About your school").fill("A caring school. QA about text for the public page.");
  await page.getByTestId("website-admissions-open").check();
  await page.getByLabel("Contact phone (shown to everyone)").fill("041 1234567");
  await page.getByLabel("Contact email (shown to everyone)").fill("office@example.pk");
  await page.getByLabel("School address (shown to everyone)").fill("Main Road, Faisalabad");
  await page.getByTestId("website-save").click();
  await expect(page.getByText("Saved. Your public page is updated.")).toBeVisible({ timeout: 30_000 });
  await noSideScroll(page);
  await shot(page, "02-office-settings-360");

  // Public page, signed out: school name/headline/about/contact + form.
  await page.context().clearCookies();
  const publicResponse = await page.goto(`/school?school=${S}`);
  expect(publicResponse?.headers()["cache-control"] ?? "").toContain("no-store");
  await expect(page.getByText(HEADLINE)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("school-about")).toContainText("A caring school");
  await expect(page.getByTestId("school-contact")).toContainText("041 1234567");
  await expect(page.getByText("Admissions are open", { exact: true })).toBeVisible();
  await noSideScroll(page);
  await shot(page, "03-public-page-360");
  await page.setViewportSize({ width: 1280, height: 900 });
  await noSideScroll(page);
  await shot(page, "10-public-desktop-1280");
  await page.setViewportSize({ width: 360, height: 800 });

  // Consent is required before anything is sent.
  await page.getByLabel("Your name (parent)").fill(PARENT);
  await page.getByLabel("Your mobile number").fill(PHONE_SHOWN);
  await page.getByLabel("Class for admission").fill("Grade 5");
  await page.getByLabel("Message (optional)").fill("Please share fee details.");
  await page.getByTestId("inquiry-send").click();
  await expect(page.getByText(/tick the box/)).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("inquiry-consent").check();
  await page.getByTestId("inquiry-send").click();
  await expect(page.getByTestId("inquiry-sent")).toContainText("your inquiry is sent", { timeout: 30_000 });
  await noSideScroll(page);
  await shot(page, "04-inquiry-sent-360");
});

test("office inbox: contacted then converted; teacher gets no access", async ({ page }) => {
  await signIn(page, "admin");
  await page.goto("/admin/website");
  const item = page.getByTestId("inquiry-item").filter({ hasText: PARENT });
  await expect(item).toBeVisible({ timeout: 30_000 });
  await expect(item).toContainText("Grade 5");
  await expect(item).toContainText("Please share fee details.");
  await expect(item.getByTestId("inquiry-call")).toContainText(PHONE_SHOWN);
  await expect(item.getByTestId("inquiry-status-pill")).toHaveText("New");
  await noSideScroll(page);
  await shot(page, "05-office-inbox-360");

  await item.getByTestId("inquiry-status").selectOption("contacted");
  await item.getByLabel(/Office note/).fill("Called, visit on Monday.");
  await item.getByTestId("inquiry-save").click();
  await expect(item.getByTestId("inquiry-status-pill")).toHaveText("Contacted", { timeout: 30_000 });
  await expect(item.getByTestId("inquiry-status")).toHaveValue("contacted");

  await item.getByTestId("inquiry-status").selectOption("converted");
  await item.getByLabel(/Office note/).fill("Admitted via Students, Grade 5-A.");
  await item.getByTestId("inquiry-save").click();
  await expect(item.getByTestId("inquiry-status-pill")).toHaveText("Converted", { timeout: 30_000 });
  await expect(item.getByTestId("inquiry-status")).toHaveValue("converted");
  await expect(item.getByLabel(/Office note/)).toHaveValue("Admitted via Students, Grade 5-A.");
  await shot(page, "06-inquiry-converted-360");

  const teacher = await token("teacher");
  expect((await raw("GET", "/website/inquiries", undefined, teacher)).status()).toBe(403);
  await signIn(page, "teacher");
  await page.goto("/admin/website");
  await expect(page.getByText("No access")).toBeVisible({ timeout: 30_000 });
  await shot(page, "07-teacher-no-access-360");
});

test("closing admissions hides the form; desktop; flag off hides again", async ({ page }) => {
  await signIn(page, "admin");
  await page.goto("/admin/website");
  await page.getByTestId("website-admissions-open").uncheck();
  await page.getByTestId("website-save").click();
  await expect(page.getByText("Saved. Your public page is updated.")).toBeVisible({ timeout: 30_000 });

  await page.context().clearCookies();
  await page.goto(`/school?school=${S}`);
  await expect(page.getByText("Admissions are closed right now")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("inquiry-form")).toHaveCount(0);
  await noSideScroll(page);
  await shot(page, "08-public-closed-360");

  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page, "admin");
  await page.goto("/admin/website");
  await expect(page.getByRole("heading", { name: "School website & admissions" })).toBeVisible({ timeout: 30_000 });
  const desktopItem = page.getByTestId("inquiry-item").filter({ hasText: PARENT });
  await expect(desktopItem.getByTestId("inquiry-status-pill")).toHaveText("Converted");
  await expect(desktopItem.getByLabel(/Office note/)).toHaveValue("Admitted via Students, Grade 5-A.");
  await noSideScroll(page);
  await shot(page, "09-desktop-1280");
  await page.setViewportSize({ width: 360, height: 800 });

  setPilot(false);
  expect((await raw("GET", "/website/public", undefined, "")).status()).toBe(403);
  await page.goto("/admin/website");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
});
