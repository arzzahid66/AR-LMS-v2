import { execSync } from "node:child_process";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// Phase 2: certificates (module certificates + flag student_certificates,
// pilot al-noor) at 360px: flag off = APIs 403, no links, routes 404; pilot
// on = principal adds a template, issues a certificate to the seeded
// parent's child through the search picker (print sheet + QR + serial, one
// A4 landscape PDF page), the public verify page (logged out) confirms it,
// a tampered code is refused plainly, the parent sees and prints only their
// child's certificate, the accountant gets no access, revoke makes public
// verification say revoked and hides it from the parent, flag off hides
// everything again.
// Turns the module/flag on/off on al-noor and creates QA templates/issued
// rows (all deleted afterwards): throwaway database only. QA_PSQL = a psql
// command, as in 54-idcards-api.spec.ts.

const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PSQL = process.env.QA_PSQL ?? "";
const S = "al-noor";
const RUN = Date.now().toString(36);
const TEMPLATE_NAME = `QA Character ${RUN}`;

test.skip(!PSQL, "needs a throwaway database (QA_PSQL set)");
test.describe.configure({ mode: "serial", timeout: 240_000 });

let api: APIRequestContext;
let admin = "";
let modulePrior: boolean | null = null; // null = no tenant_modules row before
let flagPrior = { stage: "off", pilot: false };
let child = { id: "", name: "", admission_no: "" };
let serial = "";
let verifyCode = "";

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
      `UPDATE feature_flags SET stage = 'pilot' WHERE key = 'student_certificates' AND stage = 'off';` +
        `INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, 'student_certificates' ON CONFLICT DO NOTHING;` +
        `INSERT INTO tenant_modules (tenant_id, module_key, enabled) SELECT current_setting('app.tenant_id')::uuid, 'certificates', true ON CONFLICT (tenant_id, module_key) DO UPDATE SET enabled = true;`,
    );
  } else {
    sql(
      `DELETE FROM feature_flag_tenants WHERE flag_key = 'student_certificates' AND tenant_id = current_setting('app.tenant_id')::uuid;`,
    );
    if (flagPrior.pilot)
      sql(
        `INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, 'student_certificates' ON CONFLICT DO NOTHING;`,
      );
    sql(
      `UPDATE feature_flags SET stage = '${flagPrior.stage}' WHERE key = 'student_certificates'` +
        (flagPrior.stage === "off"
          ? ` AND NOT EXISTS (SELECT 1 FROM feature_flag_tenants WHERE flag_key = 'student_certificates')`
          : "") +
        `;`,
    );
    if (modulePrior === null)
      sql(
        `DELETE FROM tenant_modules WHERE module_key = 'certificates' AND tenant_id = current_setting('app.tenant_id')::uuid;`,
      );
    else
      sql(
        `UPDATE tenant_modules SET enabled = ${modulePrior} WHERE module_key = 'certificates' AND tenant_id = current_setting('app.tenant_id')::uuid;`,
      );
  }
}

const cleanup = () => {
  sql(
    // Children first (FKs do not cascade). Templates/issued rows on the
    // pilot school are this spec's QA rows (the feature ships flag-off).
    `DELETE FROM issued_certificates;` + `DELETE FROM certificate_templates;`,
  );
};

test.beforeAll(async ({ playwright }) => {
  api = await playwright.request.newContext();
  admin = await token("admin");
  const prior = lastLine(sql(`SELECT enabled FROM tenant_modules WHERE module_key = 'certificates';`));
  modulePrior = prior === "" ? null : prior === "t" || prior === "true";
  flagPrior = {
    stage: lastLine(sql(`SELECT stage FROM feature_flags WHERE key = 'student_certificates';`)),
    pilot:
      lastLine(
        sql(
          `SELECT count(*) FROM feature_flag_tenants WHERE flag_key = 'student_certificates' AND tenant_id = current_setting('app.tenant_id')::uuid;`,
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
const pdfPages = (pdf: Buffer) => (pdf.toString("latin1").match(/\/Type\s*\/Page[^s]/g) ?? []).length;

test("flag off: APIs 403, no links, certificate routes 404", async ({ page }) => {
  setPilot(false);
  const principal = await token("principal");
  expect((await raw("GET", "/certificates/templates", undefined, principal)).status()).toBe(403);
  expect((await raw("GET", "/certificates/issued", undefined, principal)).status()).toBe(403);
  expect((await raw("POST", "/certificates/verify", { code: "x.y" }, "")).status()).toBe(403);
  expect((await raw("GET", "/certificates/issued", undefined, "")).status()).toBe(401);

  await signIn(page, "principal");
  await page.goto("/home");
  await expect(page.getByRole("link", { name: "Certificates", exact: true })).toHaveCount(0);
  await page.goto("/admin/certificates");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });

  await signIn(page, "parent");
  await page.goto("/parent/certificates");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
});

test("office: template, issue through the picker, print sheet, one A4 page", async ({ page }) => {
  setPilot(true);
  await signIn(page, "principal");
  await page.goto("/admin/certificates");
  await expect(page.getByRole("heading", { name: "Certificates", exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("No certificates issued yet.")).toBeVisible();
  await noSideScroll(page);

  // Add a character template (the add form is open when none exist).
  await page.getByLabel("Template name", { exact: true }).fill(TEMPLATE_NAME);
  await page.getByLabel("Heading on the certificate", { exact: true }).fill("Character Certificate");
  await page
    .getByLabel("Certificate wording", { exact: true })
    .fill(
      "This is to certify that {student_name} (admission no. {admission_no}) of {class} at {school_name} {reason}.",
    );
  await page.getByRole("button", { name: "Save template", exact: true }).click();
  // The add form closes once a template exists, so "Saved." hides with it.
  await expect(page.locator("summary").filter({ hasText: TEMPLATE_NAME })).toBeVisible({ timeout: 30_000 });
  await page.reload();
  await expect(page.locator("summary").filter({ hasText: TEMPLATE_NAME })).toBeVisible({ timeout: 30_000 });

  // Issue to the parent's child via the search picker.
  const issue = page.locator("form").filter({ has: page.getByRole("button", { name: "Issue certificate", exact: true }) });
  await issue.getByLabel("Template", { exact: true }).selectOption({ label: TEMPLATE_NAME });
  await issue.getByLabel("Student", { exact: true }).fill(child.admission_no);
  const pick = issue.getByRole("button", { name: new RegExp(child.admission_no) });
  await expect(pick).toHaveCount(1, { timeout: 30_000 });
  await pick.click();
  await issue.getByLabel(/Reason \/ position/).fill("has good character");
  await issue.getByRole("button", { name: "Issue certificate", exact: true }).click();

  const sheet = page.getByTestId("certificate-print");
  await expect(sheet).toBeVisible({ timeout: 30_000 });
  const face = sheet.getByTestId("certificate-face").first();
  await expect(face).toContainText("Character Certificate");
  await expect(face).toContainText(child.name);
  await expect(face).toContainText("has good character");
  await expect(face.locator("svg")).toBeVisible(); // QR verification code
  serial = (await face.innerText()).match(/CERT-\d{4}-\d{6}/)?.[0] ?? "";
  expect(serial, "serial number printed").toBeTruthy();
  await noSideScroll(page);
  const pdf = await page.pdf({ format: "A4", printBackground: true, preferCSSPageSize: true });
  expect(pdfPages(pdf), "one certificate prints on one A4 page").toBe(1);
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(sheet).toHaveCount(0);

  // The issued list shows it; the API carries the verify code for the QR.
  await page.goto(`/admin/certificates?q=${encodeURIComponent(serial)}`);
  const row = page.getByTestId("issued-certificate").filter({ hasText: child.name });
  await expect(row).toHaveCount(1, { timeout: 30_000 });
  await expect(row).toContainText("Issued");
  const principal = await token("principal");
  const issued = (await call("GET", `/certificates/issued?search=${serial}`, undefined, principal)) as {
    items: { verify_code: string }[];
  };
  verifyCode = issued.items[0].verify_code;
  expect(verifyCode).toBeTruthy();
  await noSideScroll(page);
});

test("public verify confirms, tampered code refused, parent sees own child", async ({ page }) => {
  // Logged out: the QR landing page.
  await page.context().clearCookies();
  await page.goto(`/verify/certificate?school=${S}&code=${encodeURIComponent(verifyCode)}`);
  const result = page.getByTestId("verify-result");
  await expect(result).toContainText("This is a genuine certificate.", { timeout: 30_000 });
  await expect(result).toContainText(child.name);
  await expect(result).toContainText(serial);
  await noSideScroll(page);

  await page.goto(`/verify/certificate?school=${S}&code=${encodeURIComponent(verifyCode.slice(0, -2) + "zz")}`);
  await expect(page.getByTestId("verify-result")).toContainText("does not match any certificate", {
    timeout: 30_000,
  });

  // Parent: own child's certificate only, with print.
  await signIn(page, "parent");
  await page.goto(`/parent/certificates?child=${child.id}`);
  const card = page.getByTestId("parent-certificate");
  await expect(card).toHaveCount(1, { timeout: 30_000 });
  await expect(card).toContainText(serial);
  await card.getByRole("button", { name: "Print", exact: true }).click();
  await expect(page.getByTestId("certificate-print")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("certificate-face").first()).toContainText(child.name);
  await noSideScroll(page);

  // Accountant: no certificates access.
  await signIn(page, "accountant");
  await page.goto("/admin/certificates");
  await expect(page.getByText(/No access|not have permission|do not have access/i).first()).toBeVisible({
    timeout: 30_000,
  });
});

test("revoke: verification says revoked, parent no longer sees it, flag off hides all", async ({ page }) => {
  await signIn(page, "principal");
  await page.goto(`/admin/certificates?q=${encodeURIComponent(serial)}`);
  const row = page.getByTestId("issued-certificate").filter({ hasText: child.name });
  await expect(row).toHaveCount(1, { timeout: 30_000 });
  await row.getByRole("button", { name: "Revoke", exact: true }).click();
  await row.getByLabel("Reason for revoking", { exact: true }).fill("Issued by mistake");
  await row.getByRole("button", { name: "Yes, revoke it", exact: true }).click();
  await expect(row).toContainText("Revoked", { timeout: 30_000 });

  await page.context().clearCookies();
  await page.goto(`/verify/certificate?school=${S}&code=${encodeURIComponent(verifyCode)}`);
  await expect(page.getByTestId("verify-result")).toContainText("was revoked by the school", {
    timeout: 30_000,
  });

  await signIn(page, "parent");
  await page.goto(`/parent/certificates?child=${child.id}`);
  await expect(page.getByText("No certificates have been issued for this child yet.")).toBeVisible({
    timeout: 30_000,
  });

  setPilot(false);
  const principal = await token("principal");
  expect((await raw("GET", "/certificates/issued", undefined, principal)).status()).toBe(403);
  expect((await raw("POST", "/certificates/verify", { code: verifyCode }, "")).status()).toBe(403);
  await signIn(page, "principal");
  await page.goto("/admin/certificates");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
});
