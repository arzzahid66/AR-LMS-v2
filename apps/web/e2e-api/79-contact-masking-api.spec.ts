import { execSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// Contact masking completion: a fees.view + website.view only caller sees
// the online-fees payer phone and the admission-inquiry phone masked, with
// a quiet note and never a tel: link; admin (manage) sees both whole with
// the call link and no note. Turns the online_fees + school_website flags
// and fees + website modules on for al-noor and creates QA rows (deleted
// afterwards): throwaway database only. QA_PSQL = a psql command, as in
// 57-online-fees-api.spec.ts. Dummy phones only.

const PW = "fss-dev-pass-2026";
const VIEWER_PW = "Viewer-pass-QA-2026!x";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PSQL = process.env.QA_PSQL ?? "";
const SHOTS = process.env.SCREENSHOT_DIR ?? "";
const S = "al-noor";
const RUN = Date.now().toString(36).toUpperCase();
const REFERENCE = `QA-MASK-${RUN}`;
const PARENT_NAME = `QA Mask Parent ${RUN}`;
const VIEWER = `qa-viewer-${RUN.toLowerCase()}`;
const INQUIRY_PHONE = `0300${String(Date.now()).slice(-7)}`;

test.skip(!PSQL, "needs a throwaway database (QA_PSQL set)");
test.describe.configure({ mode: "serial", timeout: 240_000 });

let api: APIRequestContext;
let admin = "";
let period = "";
const prior: Record<string, { stage: string; pilot: boolean; module: boolean | null }> = {};

async function raw(method: string, path: string, data?: unknown, token = admin, school = S) {
  return api.fetch(`${API}/api/v1${path}`, {
    method,
    data,
    headers: { "X-Tenant": school, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
}
async function call(method: string, path: string, data?: unknown, token = admin) {
  const res = await raw(method, path, data, token);
  expect(res.ok(), `${method} ${path}: ${res.status()} ${await res.text()}`).toBe(true);
  return res.status() === 204 ? null : res.json();
}
const token = async (username: string, password = PW) =>
  (await (await raw("POST", "/auth/login", { username, password }, "")).json()).access_token as string;
const sql = (statement: string) =>
  execSync(`${PSQL} -v ON_ERROR_STOP=1 -tA`, {
    input: `SET app.user_id = '00000000-0000-0000-0000-000000000000';\nSELECT set_config('app.tenant_id', id::text, false) FROM tenants WHERE slug = '${S}';\n${statement}`,
  }).toString();
const lastLine = (out: string) => out.trim().split("\n").pop()?.trim() ?? "";

const FLAGS: [string, string][] = [
  ["online_fees", "fees"],
  ["school_website", "website"],
];

function setPilot(on: boolean) {
  for (const [flag, mod] of FLAGS) {
    if (on) {
      sql(
        `UPDATE feature_flags SET stage = 'pilot' WHERE key = '${flag}' AND stage = 'off';` +
          `INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, '${flag}' ON CONFLICT DO NOTHING;` +
          `INSERT INTO tenant_modules (tenant_id, module_key, enabled) SELECT current_setting('app.tenant_id')::uuid, '${mod}', true ON CONFLICT (tenant_id, module_key) DO UPDATE SET enabled = true;`,
      );
    } else {
      const p = prior[flag];
      sql(`DELETE FROM feature_flag_tenants WHERE flag_key = '${flag}' AND tenant_id = current_setting('app.tenant_id')::uuid;`);
      if (p?.pilot)
        sql(
          `INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, '${flag}' ON CONFLICT DO NOTHING;`,
        );
      sql(
        `UPDATE feature_flags SET stage = '${p?.stage ?? "off"}' WHERE key = '${flag}'` +
          ((p?.stage ?? "off") === "off"
            ? ` AND NOT EXISTS (SELECT 1 FROM feature_flag_tenants WHERE flag_key = '${flag}')`
            : "") +
          `;`,
      );
      if (!p || p.module === null)
        sql(`DELETE FROM tenant_modules WHERE module_key = '${mod}' AND tenant_id = current_setting('app.tenant_id')::uuid;`);
      else
        sql(
          `UPDATE tenant_modules SET enabled = ${p.module} WHERE module_key = '${mod}' AND tenant_id = current_setting('app.tenant_id')::uuid;`,
        );
    }
  }
}

const cleanup = () => {
  sql(
    `DELETE FROM online_payment_proofs WHERE submission_id IN (SELECT id FROM online_payment_submissions WHERE reference LIKE 'QA-MASK-%');` +
      `DELETE FROM online_payment_submissions WHERE reference LIKE 'QA-MASK-%';` +
      `DELETE FROM admission_inquiry_notifications WHERE inquiry_id IN (SELECT id FROM admission_inquiries WHERE parent_name LIKE 'QA Mask Parent %');` +
      `DELETE FROM admission_inquiries WHERE parent_name LIKE 'QA Mask Parent %';` +
      `DELETE FROM school_website_settings WHERE tenant_id = current_setting('app.tenant_id')::uuid;` +
      (period
        ? `DELETE FROM fee_challan_notifications WHERE challan_id IN (SELECT id FROM fee_challans WHERE period = '${period}');` +
          `DELETE FROM fee_challan_items WHERE challan_id IN (SELECT id FROM fee_challans WHERE period = '${period}');` +
          `DELETE FROM fee_challan_previous WHERE challan_id IN (SELECT id FROM fee_challans WHERE period = '${period}') OR source_challan_id IN (SELECT id FROM fee_challans WHERE period = '${period}');` +
          `DELETE FROM fee_challans WHERE period = '${period}';`
        : "") +
      `DELETE FROM refresh_tokens WHERE user_id IN (SELECT id FROM users WHERE username LIKE 'qa-viewer-%');` +
      `DELETE FROM user_roles WHERE user_id IN (SELECT id FROM users WHERE username LIKE 'qa-viewer-%');` +
      `DELETE FROM users WHERE username LIKE 'qa-viewer-%';` +
      `DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE key LIKE 'qa_viewer_%');` +
      `DELETE FROM roles WHERE key LIKE 'qa_viewer_%';`,
  );
};

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}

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

// A 200x200 green PNG proof screenshot (same dummy as spec 57).
const PROOF_PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAMgAAADICAIAAAAiOjnJAAACF0lEQVR4nO3SQQ3AIADAQEDD5CAM+TOxhmS5U9BH53P2gK+t2wH8k7FIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLxAujYQJYhX6cFwAAAABJRU5ErkJggg==";

test.beforeAll(async ({ playwright }) => {
  api = await playwright.request.newContext();
  admin = await token("admin");
  for (const [flag, mod] of FLAGS) {
    const moduleRow = lastLine(sql(`SELECT enabled FROM tenant_modules WHERE module_key = '${mod}';`));
    prior[flag] = {
      stage: lastLine(sql(`SELECT stage FROM feature_flags WHERE key = '${flag}';`)) || "off",
      pilot:
        lastLine(
          sql(`SELECT count(*) FROM feature_flag_tenants WHERE flag_key = '${flag}' AND tenant_id = current_setting('app.tenant_id')::uuid;`),
        ) !== "0",
      module: moduleRow === "" ? null : moduleRow === "t" || moduleRow === "true",
    };
  }
  setPilot(true);
  cleanup();

  // View-only caller: fees.view + website.view, nothing else.
  const role = await call("POST", "/roles", {
    key: `qa_viewer_${RUN.toLowerCase()}`,
    name: "QA viewer",
    permissions: ["fees.view", "website.view"],
  });
  const user = await call("POST", "/users", { username: VIEWER, temporary_password: VIEWER_PW });
  await call("POST", `/users/${user.id}/roles`, { role_id: role.id, branch_id: null });
  const temp = await token(VIEWER, VIEWER_PW);
  await call("POST", "/auth/change-password", { current_password: VIEWER_PW, new_password: PW }, temp);

  // Online-fees submission with a dummy payer phone, via the parent API.
  await call("PUT", "/fees/online/accounts/jazzcash", {
    account_title: "Al-Noor Public School",
    account_number: "03001234567",
    instructions: "",
    bank_name: "",
    is_enabled: true,
  });
  const parent = await token("parent");
  const children = (await call("GET", "/parent/children", undefined, parent)) as { id: string }[];
  expect(children.length, "seeded parent has a child").toBeGreaterThanOrEqual(1);
  const childId = children[0].id;
  const student = await call("GET", `/fees/students/${childId}`);
  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  period = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, "0")}`;
  await call("POST", "/fees/challans/generate", {
    class_id: student.class_id,
    period,
    due_date: new Date(next.getFullYear(), next.getMonth(), 10).toISOString().slice(0, 10),
  });
  const challans = await call("GET", `/parent/children/${childId}/challans`, undefined, parent);
  const open = challans.items.find((c: { balance_minor: number }) => c.balance_minor > 0);
  expect(open, "an unpaid challan exists").toBeTruthy();
  await call(
    "POST",
    `/parent/children/${childId}/online-fees`,
    {
      challan_id: open.id,
      method: "jazzcash",
      amount_minor: 100000,
      reference: REFERENCE,
      payer_name: "QA Payer",
      payer_phone: "0300-1234567",
      paid_on: now.toISOString().slice(0, 10),
      proof_base64: PROOF_PNG_B64,
      idempotency_key: crypto.randomUUID(),
    },
    parent,
  );

  // Admission inquiry with a dummy phone, via the public form API.
  await call("PUT", "/website/settings", {
    headline: null,
    about: null,
    admissions_open: true,
    admissions_opens_on: null,
    admissions_closes_on: null,
    contact_phone: null,
    contact_email: null,
    contact_address: null,
  });
  const inquiry = await raw(
    "POST",
    "/website/public/inquiries",
    {
      parent_name: PARENT_NAME,
      phone: INQUIRY_PHONE,
      child_class: "Grade 1",
      message: "QA inquiry",
      consent: true,
      website_url: "",
    },
    "",
  );
  expect(inquiry.ok(), `public inquiry: ${inquiry.status()} ${await inquiry.text()}`).toBe(true);
});

test.afterAll(async () => {
  try {
    cleanup();
  } finally {
    setPilot(false);
    await api.dispose();
  }
});

test("view-only sees both phones masked with a quiet note and no tel: link", async ({ page }) => {
  await signIn(page, VIEWER);

  await page.goto("/admin/fees/online", { waitUntil: "networkidle" });
  const card = page.getByTestId("online-submission").filter({ hasText: REFERENCE });
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(card).toContainText("****-****567");
  await expect(card).not.toContainText("0300-1234567");
  await expect(card.getByTestId("payer-phone-masked-note")).toContainText("partly hidden");
  await expect(card.locator('a[href^="tel:"]')).toHaveCount(0);
  await noSideScroll(page);
  await shot(page, "01-viewer-online-fees-360");
  await page.setViewportSize({ width: 1280, height: 900 });
  await shot(page, "02-viewer-online-fees-desktop");
  await page.setViewportSize({ width: 360, height: 800 });

  await page.goto("/admin/website", { waitUntil: "networkidle" });
  const item = page.getByTestId("inquiry-item").filter({ hasText: PARENT_NAME });
  await expect(item).toBeVisible({ timeout: 30_000 });
  await expect(item.getByTestId("inquiry-phone-masked")).toContainText(`********${INQUIRY_PHONE.slice(-3)}`);
  await expect(item).not.toContainText(INQUIRY_PHONE);
  await expect(item.getByTestId("inquiry-masked-note")).toContainText("partly hidden");
  await expect(item.getByTestId("inquiry-call")).toHaveCount(0);
  await expect(item.locator('a[href^="tel:"]')).toHaveCount(0);
  await noSideScroll(page);
  await shot(page, "03-viewer-website-inbox-360");
  await page.setViewportSize({ width: 1280, height: 900 });
  await shot(page, "04-viewer-website-inbox-desktop");
});

test("admin sees both phones whole, call link present, no masked note", async ({ page }) => {
  await signIn(page, "admin");

  await page.goto("/admin/fees/online", { waitUntil: "networkidle" });
  const card = page.getByTestId("online-submission").filter({ hasText: REFERENCE });
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(card).toContainText("0300-1234567");
  await expect(card.getByTestId("payer-phone-masked-note")).toHaveCount(0);
  await noSideScroll(page);
  await shot(page, "05-admin-online-fees-360");

  await page.goto("/admin/website", { waitUntil: "networkidle" });
  const item = page.getByTestId("inquiry-item").filter({ hasText: PARENT_NAME });
  await expect(item).toBeVisible({ timeout: 30_000 });
  await expect(item.getByTestId("inquiry-call")).toHaveAttribute("href", `tel:${INQUIRY_PHONE}`);
  await expect(item.getByTestId("inquiry-masked-note")).toHaveCount(0);
  await expect(item.getByTestId("inquiry-phone-masked")).toHaveCount(0);
  await noSideScroll(page);
  await shot(page, "06-admin-website-inbox-360");
  await page.setViewportSize({ width: 1280, height: 900 });
  await shot(page, "07-admin-website-inbox-desktop");
});
