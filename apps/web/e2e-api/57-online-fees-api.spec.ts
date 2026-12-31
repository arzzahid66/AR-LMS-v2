import { execSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// Phase 2: online fees (fees module + flag online_fees, pilot al-noor) at
// 360px: flag off = APIs 403, no links, routes 404; pilot on = admin sets
// the JazzCash account, a fresh challan is generated, the parent pays part
// of it with a proof screenshot, the accountant verifies it into the
// ledger, the parent prints the receipt, the admin reverses it, flag off
// hides everything again. Turns the flag on/off on al-noor and creates QA
// rows (all deleted afterwards): throwaway database only. QA_PSQL = a psql
// command, as in 55-certificates-api.spec.ts.

const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PSQL = process.env.QA_PSQL ?? "";
const SHOTS = process.env.SCREENSHOT_DIR ?? "";
const S = "al-noor";
const RUN = Date.now().toString(36).toUpperCase();
const REFERENCE = `QA-TXN-${RUN}`;

test.skip(!PSQL, "needs a throwaway database (QA_PSQL set)");
test.describe.configure({ mode: "serial", timeout: 240_000 });

let api: APIRequestContext;
let admin = "";
let flagPrior = { stage: "off", pilot: false };
let child = { id: "", name: "", admission_no: "" };
let challanId = "";
let period = "";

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
      `UPDATE feature_flags SET stage = 'pilot' WHERE key = 'online_fees' AND stage = 'off';` +
        `INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, 'online_fees' ON CONFLICT DO NOTHING;`,
    );
  } else {
    sql(
      `DELETE FROM feature_flag_tenants WHERE flag_key = 'online_fees' AND tenant_id = current_setting('app.tenant_id')::uuid;`,
    );
    if (flagPrior.pilot)
      sql(
        `INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, 'online_fees' ON CONFLICT DO NOTHING;`,
      );
    sql(
      `UPDATE feature_flags SET stage = '${flagPrior.stage}' WHERE key = 'online_fees'` +
        (flagPrior.stage === "off"
          ? ` AND NOT EXISTS (SELECT 1 FROM feature_flag_tenants WHERE flag_key = 'online_fees')`
          : "") +
        `;`,
    );
  }
}

const cleanup = () => {
  sql(
    // Children first (FKs do not cascade). Online-fee rows on the pilot
    // school are this spec's QA rows (the feature ships flag-off), plus the
    // QA period's challans and the payments made into them.
    `DELETE FROM online_payment_proofs;` +
      `DELETE FROM online_payment_submissions;` +
      `DELETE FROM online_payment_accounts;` +
      (period
        ? `DELETE FROM payment_allocations WHERE challan_id IN (SELECT id FROM fee_challans WHERE period = '${period}');` +
          `DELETE FROM payments WHERE reference LIKE 'QA-TXN-%';` +
          `DELETE FROM fee_challan_items WHERE challan_id IN (SELECT id FROM fee_challans WHERE period = '${period}');` +
          `DELETE FROM fee_challan_previous WHERE challan_id IN (SELECT id FROM fee_challans WHERE period = '${period}') OR source_challan_id IN (SELECT id FROM fee_challans WHERE period = '${period}');` +
          `DELETE FROM fee_challans WHERE period = '${period}';`
        : ""),
  );
};

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}

test.beforeAll(async ({ playwright }) => {
  api = await playwright.request.newContext();
  admin = await token("admin");
  flagPrior = {
    stage: lastLine(sql(`SELECT stage FROM feature_flags WHERE key = 'online_fees';`)),
    pilot:
      lastLine(
        sql(
          `SELECT count(*) FROM feature_flag_tenants WHERE flag_key = 'online_fees' AND tenant_id = current_setting('app.tenant_id')::uuid;`,
        ),
      ) !== "0",
  };
  setPilot(false); // start from off, whatever a previous run left
  cleanup();

  const parent = await token("parent");
  const children = (await call("GET", "/parent/children", undefined, parent)) as {
    id: string;
    first_name: string;
    last_name: string | null;
    admission_no: string;
  }[];
  expect(children.length, "seeded parent has a child").toBeGreaterThanOrEqual(1);
  child = {
    id: children[0].id,
    name: [children[0].first_name, children[0].last_name].filter(Boolean).join(" "),
    admission_no: children[0].admission_no,
  };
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
  await expect(page).toHaveURL(/\/(parent|admin\/(attendance|fees))$/, { timeout: 30_000 });
}
const noSideScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), page.url()).toBe(true);

// A 200x200 green PNG proof screenshot.
const PROOF_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAMgAAADICAIAAAAiOjnJAAACF0lEQVR4nO3SQQ3AIADAQEDD5CAM+TOxhmS5U9BH53P2gK+t2wH8k7FIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLhLFIGIuEsUgYi4SxSBiLxAujYQJYhX6cFwAAAABJRU5ErkJggg==",
  "base64",
);

test("flag off: APIs 403, no links, online-fee routes 404", async ({ page }) => {
  setPilot(false);
  expect((await raw("GET", "/fees/online/accounts")).status()).toBe(403);
  expect((await raw("GET", "/fees/online/submissions")).status()).toBe(403);
  expect((await raw("GET", "/fees/online/accounts", undefined, "")).status()).toBe(401);
  const parent = await token("parent");
  expect((await raw("GET", `/parent/children/${child.id}/online-fees`, undefined, parent)).status()).toBe(403);

  await signIn(page, "admin");
  await page.goto("/home");
  await expect(page.getByRole("link", { name: "Online payments", exact: true })).toHaveCount(0);
  await page.goto("/admin/fees/online");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });

  await signIn(page, "parent");
  await page.goto("/parent/fees/online");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
});

test("office settings + parent submits proof", async ({ page }) => {
  setPilot(true);

  // A fresh unpaid challan for the parent's child (next month).
  const student = await call("GET", `/fees/students/${child.id}`);
  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  period = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, "0")}`;
  const due = new Date(next.getFullYear(), next.getMonth(), 10).toISOString().slice(0, 10);
  await call("POST", "/fees/challans/generate", {
    class_id: student.class_id,
    period,
    due_date: due,
  });
  const parent = await token("parent");
  const challans = await call("GET", `/parent/children/${child.id}/challans`, undefined, parent);
  const open = challans.items.find((c: { balance_minor: number }) => c.balance_minor > 0);
  expect(open, "an unpaid challan exists").toBeTruthy();
  challanId = open.id;

  // Admin sets the JazzCash account; the accountant cannot (API 403).
  const accountant = await token("accountant");
  expect(
    (
      await raw(
        "PUT",
        "/fees/online/accounts/jazzcash",
        { account_title: "Hijack", account_number: "03009999999", is_enabled: true },
        accountant,
      )
    ).status(),
  ).toBe(403);

  await signIn(page, "admin");
  await page.goto("/admin/fees/online");
  await expect(page.getByRole("heading", { name: "Online payments", exact: true })).toBeVisible({
    timeout: 30_000,
  });
  await noSideScroll(page);
  const jazz = page.locator("form").filter({ has: page.getByRole("heading", { name: "JazzCash" }) });
  await jazz.getByLabel("Account title").fill("Al-Noor Public School");
  await jazz.getByLabel("Account / mobile number").fill("03001234567");
  await jazz.getByLabel("Instructions for parents").fill("Write the challan number in the note.");
  await jazz.getByLabel("Parents can pay this way").check();
  await jazz.getByRole("button", { name: "Save account" }).click();
  await expect(jazz.getByText("Saved.")).toBeVisible({ timeout: 30_000 });
  await shot(page, "01-office-settings-360");

  // Parent sees the account and submits a partial payment with proof.
  await signIn(page, "parent");
  await page.goto("/parent/fees/online");
  await expect(page.getByRole("heading", { name: "Pay fees online" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("online-account")).toContainText("03001234567");
  await noSideScroll(page);
  await page.getByLabel("Which challan did you pay?").selectOption(challanId);
  await page.getByLabel("Amount (Rs)").fill("1000");
  await page.getByLabel("Transaction / reference ID").fill(REFERENCE);
  await page.getByLabel(/Payment proof/).setInputFiles({
    name: "proof.png",
    mimeType: "image/png",
    buffer: PROOF_PNG,
  });
  await shot(page, "02-parent-submit-360");
  await page.getByRole("button", { name: "Send payment proof" }).click();
  await expect(page.getByText(/Sent\. The school office will check it/)).toBeVisible({ timeout: 30_000 });
  const mine = page.getByTestId("my-online-payment").filter({ hasText: REFERENCE });
  await expect(mine).toContainText("Waiting for checking", { timeout: 30_000 });
  await shot(page, "03-parent-pending-360");
});

test("accountant verifies, parent receipt, admin reverses", async ({ page }) => {
  await signIn(page, "accountant");
  await page.goto("/admin/fees/online");
  const card = page.getByTestId("online-submission").filter({ hasText: REFERENCE });
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(card).toContainText(child.name);
  await expect(card.locator("img")).toBeVisible(); // the proof screenshot
  await noSideScroll(page);
  await shot(page, "04-office-queue-360");
  await card.getByRole("button", { name: "Verify — mark fee paid" }).click();
  await expect(card).toContainText("Verified — fee paid", { timeout: 30_000 });
  await expect(card).toContainText(/Receipt RCP-/);
  await shot(page, "05-office-verified-360");

  // The ledger moved by exactly Rs 1,000.
  const history = await call("GET", `/fees/students/${child.id}`);
  const online = history.payments.filter((p: { method: string }) => p.method === "jazzcash");
  expect(online).toHaveLength(1);
  expect(online[0].amount_minor).toBe(100_000);

  await signIn(page, "parent");
  await page.goto("/parent/fees/online");
  const mine = page.getByTestId("my-online-payment").filter({ hasText: REFERENCE });
  await expect(mine).toContainText("Verified — fee paid", { timeout: 30_000 });
  await mine.getByRole("button", { name: "Print receipt" }).first().click();
  const receipt = page.getByTestId("online-receipt").first();
  await expect(receipt).toBeVisible();
  await expect(receipt).toContainText("Fee receipt");
  await expect(receipt).toContainText(child.name);
  await expect(receipt).toContainText("Rs 1,000");
  await noSideScroll(page);
  await shot(page, "06-parent-receipt-360");

  // Admin reverses with a reason; the parent sees it.
  await signIn(page, "admin");
  await page.goto("/admin/fees/online?status=verified");
  const verifiedCard = page.getByTestId("online-submission").filter({ hasText: REFERENCE });
  await expect(verifiedCard).toBeVisible({ timeout: 30_000 });
  await verifiedCard.getByLabel("Reason (the parent sees this)").fill("QA reversal check");
  await verifiedCard.getByRole("button", { name: "Reverse payment" }).click();
  await expect(verifiedCard).toHaveCount(0, { timeout: 30_000 });

  await signIn(page, "parent");
  await page.goto("/parent/fees/online");
  const reversed = page.getByTestId("my-online-payment").filter({ hasText: REFERENCE });
  await expect(reversed).toContainText("Reversed", { timeout: 30_000 });
  await expect(reversed).toContainText("QA reversal check");
  await shot(page, "07-parent-reversed-360");
});

test("flag off hides everything again", async ({ page }) => {
  setPilot(false);
  expect((await raw("GET", "/fees/online/submissions")).status()).toBe(403);
  await signIn(page, "admin");
  await page.goto("/admin/fees/online");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
  await signIn(page, "parent");
  await page.goto("/parent/fees/online");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
});
