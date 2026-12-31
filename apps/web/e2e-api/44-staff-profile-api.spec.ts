import { execSync } from "node:child_process";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// M2: staff profile (flag staff_profile, pilot al-noor) at 360px: flag off = today's
// screens; flag on = list -> profile -> edit -> save, view-only masked with no edit
// controls, linked teacher sees own profile read-only.
// Turns the flag on/off and adds people to al-noor: throwaway database only.
// QA_PSQL = a psql command, as in 41-leave-requests-api.spec.ts.

const PW = "fss-dev-pass-2026";
const OWN = "Profile-own-pass-77!";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PSQL = process.env.QA_PSQL ?? "";
const S = "al-noor";
const RUN = Date.now().toString(36);
const NAME = `Profile Teacher ${RUN}`;
const users = { teacher: `sp-t-${RUN}`, viewer: `sp-v-${RUN}` };

test.skip(!PSQL, "needs a throwaway database (QA_PSQL set)");
test.describe.configure({ mode: "serial", timeout: 180_000 });

let api: APIRequestContext;
let admin = "";
let staffId = "";

async function call(method: string, path: string, data?: unknown, token = admin) {
  const res = await api.fetch(`${API}/api/v1${path}`, {
    method,
    data,
    headers: { "X-Tenant": S, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  expect(res.ok(), `${method} ${path}: ${res.status()} ${await res.text()}`).toBe(true);
  return res.status() === 204 ? null : res.json();
}
const token = async (username: string, password = OWN) =>
  (await call("POST", "/auth/login", { username, password }, "")).access_token as string;
const sql = (statement: string) =>
  execSync(`${PSQL} -v ON_ERROR_STOP=1 -tA`, {
    input: `SET app.user_id = '00000000-0000-0000-0000-000000000000';\nSELECT set_config('app.tenant_id', id::text, false) FROM tenants WHERE slug = '${S}';\n${statement}`,
  }).toString();
const flag = (on: boolean) =>
  sql(
    on
      ? "UPDATE feature_flags SET stage = 'pilot' WHERE key = 'staff_profile' AND stage = 'off';" +
          "INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, 'staff_profile' ON CONFLICT DO NOTHING;"
      : "DELETE FROM feature_flag_tenants WHERE flag_key = 'staff_profile' AND tenant_id = current_setting('app.tenant_id')::uuid;",
  );
const cleanup = () =>
  sql(
    `DELETE FROM staff WHERE name LIKE '%${RUN}%';` +
      `DELETE FROM refresh_tokens WHERE user_id IN (SELECT id FROM users WHERE username LIKE 'sp-%-${RUN}');` +
      `DELETE FROM user_roles WHERE user_id IN (SELECT id FROM users WHERE username LIKE 'sp-%-${RUN}');` +
      `DELETE FROM users WHERE username LIKE 'sp-%-${RUN}';` +
      `DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE key = 'sp_view_${RUN}');` +
      `DELETE FROM roles WHERE key = 'sp_view_${RUN}';`,
  );

async function makeUser(username: string, roleId: string) {
  const user = await call("POST", "/users", { username, temporary_password: `${OWN}-temp` });
  await call("POST", `/users/${user.id}/roles`, { role_id: roleId, branch_id: null });
  await call("POST", "/auth/change-password", { current_password: `${OWN}-temp`, new_password: OWN }, await token(username, `${OWN}-temp`));
  return user.id as string;
}

test.beforeAll(async ({ playwright }) => {
  api = await playwright.request.newContext();
  admin = await token("admin", PW);
  flag(false);
  cleanup();
  const branch = (await call("GET", "/branches")).find((b: { is_main: boolean }) => b.is_main).id;
  const roles = (await call("GET", "/roles")) as { id: string; key: string }[];
  const teacherId = await makeUser(users.teacher, roles.find((r) => r.key === "teacher")!.id);
  const viewRole = await call("POST", "/roles", { key: `sp_view_${RUN}`, name: `Profile viewer ${RUN}`, permissions: ["staff.view"] });
  await makeUser(users.viewer, viewRole.id);
  const staff = await call("POST", "/students/staff", {
    name: NAME,
    branch_id: branch,
    user_id: teacherId,
    designation: "Teacher",
    phone: "0300 1234567",
    email: `before-${RUN}@example.com`,
    address: `1 Before Street ${RUN}`,
  });
  staffId = staff.id;
});

test.afterAll(async () => {
  cleanup();
  flag(false);
  sql("UPDATE feature_flags SET stage = 'off' WHERE key = 'staff_profile' AND NOT EXISTS (SELECT 1 FROM feature_flag_tenants WHERE flag_key = 'staff_profile');");
  await api.dispose();
});

async function signIn(page: Page, username: string, password = OWN) {
  await page.context().clearCookies();
  await page.goto(`/login?school=${S}`);
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/(teacher|admin\/(attendance|staff))$/, { timeout: 30_000 });
}
const noSideScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), page.url()).toBe(true);

test("flag off: no profile links or pages, no email/address on the add form", async ({ page }) => {
  flag(false);
  await signIn(page, "principal", PW);
  await page.goto("/admin/staff");
  await expect(page.getByText(NAME)).toBeVisible();
  await expect(page.getByRole("link", { name: `View profile of ${NAME}` })).toHaveCount(0);
  await page.goto(`/admin/staff/${staffId}`);
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await page.goto("/admin/my-profile");
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await page.goto("/admin/staff/new");
  await expect(page.locator("#sf-name")).toBeVisible();
  await expect(page.locator("#sf-email")).toHaveCount(0);
  await expect(page.locator("#sf-address")).toHaveCount(0);
});

test("flag on: list -> profile -> edit -> save; add form gains email/address", async ({ page }) => {
  flag(true);
  await signIn(page, "principal", PW);
  await page.goto("/admin/staff");
  await page.getByRole("link", { name: `View profile of ${NAME}` }).click();
  await expect(page).toHaveURL(new RegExp(`/admin/staff/${staffId}$`));
  await expect(page.getByRole("heading", { name: NAME })).toBeVisible();
  await expect(page.locator("main")).toContainText(`before-${RUN}@example.com`);
  await expect(page.locator("main")).toContainText(`1 Before Street ${RUN}`);
  await noSideScroll(page);

  await page.getByRole("button", { name: "Edit profile" }).click();
  await page.locator("#sp-email").fill(`after-${RUN}@example.com`);
  await page.locator("#sp-address").fill(`2 After Street ${RUN}`);
  await page.locator("#sp-desig").fill("Senior Teacher");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.locator("main")).toContainText(`after-${RUN}@example.com`);
  await expect(page.locator("main")).toContainText(`2 After Street ${RUN}`);
  await expect(page.locator("main")).toContainText("Senior Teacher");
  await expect(page.getByRole("button", { name: "Edit profile" })).toBeVisible();
  await noSideScroll(page);

  await page.goto("/admin/staff/new");
  await expect(page.locator("#sf-email")).toBeVisible();
  await expect(page.locator("#sf-address")).toBeVisible();
  await page.locator("#sf-name").fill(`Profile Added ${RUN}`);
  await page.locator("#sf-email").fill(`added-${RUN}@example.com`);
  await page.locator("#sf-address").fill(`3 Added Street ${RUN}`);
  await page.getByRole("button", { name: "Add staff member", exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/staff$/);
  await page.getByRole("link", { name: `View profile of Profile Added ${RUN}` }).click();
  await expect(page.locator("main")).toContainText(`added-${RUN}@example.com`);
  await expect(page.locator("main")).toContainText(`3 Added Street ${RUN}`);
});

test("view-only sees masked details and no edit controls", async ({ page }) => {
  flag(true);
  await signIn(page, users.viewer);
  await page.goto("/admin/staff");
  await expect(page.locator("main")).toContainText("****");
  await expect(page.locator("main")).not.toContainText("0300 1234567");
  await page.getByRole("link", { name: `View profile of ${NAME}` }).click();
  await expect(page.locator("main")).toContainText("hidden because you can view");
  await expect(page.locator("main")).not.toContainText(`after-${RUN}@example.com`);
  await expect(page.locator("main")).not.toContainText(`2 After Street ${RUN}`);
  await expect(page.getByRole("button", { name: "Edit profile" })).toHaveCount(0);
  await noSideScroll(page);
});

test("linked teacher sees own profile read-only; unlinked login gets a friendly message", async ({ page }) => {
  flag(true);
  await signIn(page, users.teacher);
  await page.goto("/teacher");
  await page.getByRole("link", { name: "My profile" }).click();
  await expect(page).toHaveURL(/\/teacher\/my-profile$/);
  await expect(page.getByRole("heading", { name: NAME })).toBeVisible();
  await expect(page.locator("main")).toContainText(`after-${RUN}@example.com`);
  await expect(page.locator("main")).toContainText("Ask the office to correct anything wrong");
  await expect(page.getByRole("button", { name: "Edit profile" })).toHaveCount(0);
  await noSideScroll(page);

  await signIn(page, users.viewer);
  await page.goto("/admin/my-profile");
  await expect(page.locator("main")).toContainText("not linked to a staff record");
});
