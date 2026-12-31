import { execSync } from "node:child_process";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// M2: registration wizard (flag registration_wizard, pilot al-noor) at 390px.
// Regression cover for two QA bugs: (1) Next on step 3 auto-submitted on entering
// review (React reused the button node, mutating type button->submit mid-click);
// (2) sibling mode created a new family (family_id captured at mount went stale
// after soft navigation via "Use this family").
// Turns the flag on/off and adds QA students to al-noor: throwaway database only.
// QA_PSQL = a psql command, as in 41-leave-requests-api.spec.ts.

const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PSQL = process.env.QA_PSQL ?? "";
const S = "al-noor";
const RUN = Date.now().toString(36).toUpperCase();
const ADM1 = `QA-WIZ-${RUN}-1`;
const ADM2 = `QA-WIZ-${RUN}-2`;

test.skip(!PSQL, "needs a throwaway database (QA_PSQL set)");
test.describe.configure({ mode: "serial", timeout: 180_000 });
test.use({ viewport: { width: 390, height: 844 } });

let api: APIRequestContext;
let admin = "";

async function call(method: string, path: string, data?: unknown, token = admin) {
  const res = await api.fetch(`${API}/api/v1${path}`, {
    method,
    data,
    headers: { "X-Tenant": S, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  expect(res.ok(), `${method} ${path}: ${res.status()} ${await res.text()}`).toBe(true);
  return res.status() === 204 ? null : res.json();
}
const sql = (statement: string) =>
  execSync(`${PSQL} -v ON_ERROR_STOP=1 -tA`, {
    input: `SET app.user_id = '00000000-0000-0000-0000-000000000000';\nSELECT set_config('app.tenant_id', id::text, false) FROM tenants WHERE slug = '${S}';\n${statement}`,
  }).toString();
const flag = (on: boolean) =>
  sql(
    on
      ? "INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, 'registration_wizard' ON CONFLICT DO NOTHING;"
      : "DELETE FROM feature_flag_tenants WHERE flag_key = 'registration_wizard' AND tenant_id = current_setting('app.tenant_id')::uuid;",
  );
const cleanup = () =>
  sql(
    `DELETE FROM enrollments WHERE student_id IN (SELECT id FROM students WHERE admission_no LIKE 'QA-WIZ-${RUN}%');` +
      `DELETE FROM student_guardians WHERE student_id IN (SELECT id FROM students WHERE admission_no LIKE 'QA-WIZ-${RUN}%');` +
      `DELETE FROM students WHERE admission_no LIKE 'QA-WIZ-${RUN}%';` +
      `DELETE FROM guardians WHERE first_name = 'QaWiz${RUN}';` +
      `DELETE FROM families WHERE address = 'QA-WIZ-${RUN} address' AND NOT EXISTS (SELECT 1 FROM students WHERE family_id = families.id);`,
  );

async function login(page: Page) {
  await page.goto(`/login?school=${S}`);
  await page.getByLabel("Username").fill("principal");
  await page.getByLabel("Password", { exact: true }).fill(PW);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/admin\/attendance$/);
}
const next = (page: Page) => page.getByRole("button", { name: "Next", exact: true }).click();
const step = async (page: Page, n: number) => {
  await expect(page.getByText(`Step ${n} of 4:`).first()).toBeVisible();
  const sw = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(sw).toBeLessThanOrEqual(390);
};

test.beforeAll(async ({ playwright }) => {
  api = await playwright.request.newContext();
  admin = (await call("POST", "/auth/login", { username: "admin", password: PW }, "")).access_token;
  sql("UPDATE feature_flags SET stage = 'pilot' WHERE key = 'registration_wizard' AND stage = 'off';");
  flag(true);
  cleanup();
});

test.afterAll(async () => {
  cleanup();
  flag(false);
  await api.dispose();
});

test("wizard saves only on Save, sibling joins the same family", async ({ page }) => {
  await login(page);
  await page.goto("/admin/students/new");
  await step(page, 1);
  await page.locator("#st-first").fill(`QaWiz${RUN}`);
  await page.locator("#st-last").fill("Wizardtest");
  await next(page);
  await step(page, 2);
  await page.locator("#g1-name").fill(`QaWiz${RUN} Father`);
  await page.locator("#g1-phone").fill("03001234567");
  await page.locator("#st-addr").fill(`QA-WIZ-${RUN} address`);
  await next(page);
  await step(page, 3);
  await page.locator("#st-adm").fill(ADM1);
  await next(page);
  await step(page, 4);
  // Bug 1: entering review must not submit. Give an auto-submit time to land.
  await page.waitForTimeout(2500);
  await expect(page.getByRole("button", { name: "Add student", exact: true })).toBeEnabled();
  // Next's route announcer is an empty role="alert"; only real errors have text.
  const alertText = (await page.locator('[role="alert"]').allInnerTexts()).filter((x) => x.trim());
  expect(alertText, `no error before Save, got: ${alertText.join(" | ")}`).toHaveLength(0);
  const before = await call("GET", `/students?q=${ADM1}`);
  expect(before.items ?? before).toHaveLength(0);
  await page.getByRole("button", { name: "Add student", exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/students\/[0-9a-f-]{36}$/);
  await expect(page.locator("main")).toContainText(ADM1);

  // Sibling via the family search card (soft navigation), no extra guardian.
  await page.goto("/admin/students/new");
  await step(page, 1);
  await page.locator("#fam-q").fill(ADM1);
  await page.locator('form[role="search"] button[type="submit"]').click();
  await page.getByRole("link", { name: "Use this family" }).first().click();
  await expect(page).toHaveURL(/family=/);
  await step(page, 1);
  await page.locator("#st-first").fill(`QaWiz${RUN}Sibling`);
  await next(page);
  await step(page, 2);
  await expect(page.locator("main")).toContainText("guardians are kept");
  await expect(page.locator("#g2-name")).toHaveCount(0);
  await next(page); // extra guardian left empty: optional for a sibling
  await step(page, 3);
  await page.locator("#st-adm").fill(ADM2);
  await next(page);
  await step(page, 4);
  await page.waitForTimeout(1500);
  await expect(page.getByRole("button", { name: "Add student", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "Add student", exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/students\/[0-9a-f-]{36}$/);
  await expect(page.locator("main")).toContainText(ADM2);

  // Bug 2: the sibling must be in the first student's family, not a new one.
  const families = await call("GET", `/students/families?q=${ADM2}`);
  const fam = (families as { students: { admission_no: string }[] }[]).find((f) =>
    f.students.some((s) => s.admission_no === ADM2),
  );
  expect(fam, "family containing the sibling").toBeTruthy();
  expect(fam!.students.map((s) => s.admission_no).sort()).toEqual([ADM1, ADM2].sort());
});
