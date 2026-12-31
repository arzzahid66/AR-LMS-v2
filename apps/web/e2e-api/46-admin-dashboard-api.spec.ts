import { execSync } from "node:child_process";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// M5: admin dashboard (flag admin_dashboard, pilot al-noor) at 360px: flag off =
// /admin redirects to settings, no dashboard link, summary API 403; flag on =
// principal sees people/attendance/fees matching the summary API, accountant
// sees students+fees only, teacher API shape is students+own attendance (no
// staff/fees), no current session still loads without the attendance card,
// other school stays 403, flag off hides everything again.
// Turns the flag on/off on al-noor and briefly clears its current session
// (restored in the same test and in afterAll): throwaway database only.
// QA_PSQL = a psql command, as in 45-teaching-assignments-api.spec.ts.

const PW = "fss-dev-pass-2026";
const OWN = "Dash-own-pass-77!";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PSQL = process.env.QA_PSQL ?? "";
const S = "al-noor";
const RUN = Date.now().toString(36);
const teacherUser = `dash-t-${RUN}`;

test.skip(!PSQL, "needs a throwaway database (QA_PSQL set)");
test.describe.configure({ mode: "serial", timeout: 180_000 });

let api: APIRequestContext;
let admin = "";
let sessionId = "";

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
const token = async (username: string, password = OWN, school = S) =>
  (await (await raw("POST", "/auth/login", { username, password }, "", school)).json())
    .access_token as string;
const sql = (statement: string) =>
  execSync(`${PSQL} -v ON_ERROR_STOP=1 -tA`, {
    input: `SET app.user_id = '00000000-0000-0000-0000-000000000000';\nSELECT set_config('app.tenant_id', id::text, false) FROM tenants WHERE slug = '${S}';\n${statement}`,
  }).toString();
const flag = (on: boolean) =>
  sql(
    on
      ? `UPDATE feature_flags SET stage = 'pilot' WHERE key = 'admin_dashboard' AND stage = 'off';` +
          `INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, 'admin_dashboard' ON CONFLICT DO NOTHING;`
      : `DELETE FROM feature_flag_tenants WHERE flag_key = 'admin_dashboard' AND tenant_id = current_setting('app.tenant_id')::uuid;`,
  );
const flagOff = () =>
  sql(`UPDATE feature_flags SET stage = 'off' WHERE key = 'admin_dashboard' AND NOT EXISTS (SELECT 1 FROM feature_flag_tenants WHERE flag_key = 'admin_dashboard');`);
const restoreSession = () => {
  if (sessionId) sql(`UPDATE academic_sessions SET is_current = true WHERE id = '${sessionId}';`);
};
const cleanup = () =>
  sql(
    `DELETE FROM refresh_tokens WHERE user_id IN (SELECT id FROM users WHERE username = '${teacherUser}');` +
      `DELETE FROM user_roles WHERE user_id IN (SELECT id FROM users WHERE username = '${teacherUser}');` +
      `DELETE FROM users WHERE username = '${teacherUser}';`,
  );

test.beforeAll(async ({ playwright }) => {
  api = await playwright.request.newContext();
  admin = await token("admin", PW);
  flag(false);
  cleanup();
  sessionId = sql("SELECT id FROM academic_sessions WHERE is_current;").trim().split("\n").pop() ?? "";
  const roles = (await call("GET", "/roles")) as { id: string; key: string }[];
  const user = await call("POST", "/users", { username: teacherUser, temporary_password: `${OWN}-temp` });
  await call("POST", `/users/${user.id}/roles`, { role_id: roles.find((r) => r.key === "teacher")!.id, branch_id: null });
  await call("POST", "/auth/change-password", { current_password: `${OWN}-temp`, new_password: OWN }, await token(teacherUser, `${OWN}-temp`));
});

test.afterAll(async () => {
  restoreSession();
  cleanup();
  flag(false);
  flagOff();
  await api.dispose();
});

async function signIn(page: Page, username: string, password = PW) {
  await page.context().clearCookies();
  await page.goto(`/login?school=${S}`);
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/admin(\/(attendance|fees))?$/, { timeout: 30_000 }); // dashboard on: /admin; off: first work area
}
const noSideScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), page.url()).toBe(true);

test("flag off: summary 403, /admin redirects to settings, no dashboard link", async ({ page }) => {
  flag(false);
  const principal = await token("principal", PW);
  expect((await raw("GET", "/dashboard/summary", undefined, principal)).status()).toBe(403);
  expect((await raw("GET", "/dashboard/summary", undefined, "")).status()).toBe(401);
  await signIn(page, "principal");
  await page.goto("/admin");
  await expect(page).toHaveURL(/\/admin\/settings$/, { timeout: 30_000 });
  await expect(page.getByTestId("admin-dashboard")).toHaveCount(0);
  await page.goto("/home");
  await expect(page.getByRole("link", { name: "Dashboard" })).toHaveCount(0);
});

test("flag on: principal dashboard numbers match the summary API; quick links work", async ({ page }) => {
  flag(true);
  const principal = await token("principal", PW);
  const summary = await call("GET", "/dashboard/summary", undefined, principal);
  expect(summary.people.students_active).toBeGreaterThan(0);
  expect(summary.people.staff_active).not.toBeNull();
  expect(summary.attendance_today).not.toBeNull();
  expect(summary.fees).not.toBeNull();
  expect(summary.attendance_today.unmarked).toBe(
    summary.attendance_today.enrolled -
      summary.attendance_today.present -
      summary.attendance_today.absent -
      summary.attendance_today.late -
      summary.attendance_today.leave -
      summary.attendance_today.half_day,
  );

  await signIn(page, "principal");
  await page.goto("/admin");
  await expect(page.getByTestId("admin-dashboard")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("dash-students")).toContainText(String(summary.people.students_active));
  await expect(page.getByTestId("dash-staff")).toContainText(String(summary.people.staff_active));
  await expect(page.getByTestId("dash-attendance")).toContainText(String(summary.attendance_today.enrolled));
  await expect(page.getByTestId("dash-fees")).toContainText(String(summary.fees.defaulters_count));
  await noSideScroll(page);

  await page.getByTestId("dash-students").click();
  await expect(page).toHaveURL(/\/admin\/students$/, { timeout: 30_000 });
  await page.goto("/admin");
  await page.getByRole("link", { name: "Fees", exact: true }).first().click();
  await expect(page).toHaveURL(/\/admin\/fees$/, { timeout: 30_000 });
});

test("accountant sees students + fees only; teacher shape has no staff/fees; other school 403", async ({ page }) => {
  const accountant = await token("accountant", PW);
  const acc = await call("GET", "/dashboard/summary", undefined, accountant);
  expect(acc.people.students_active).not.toBeNull();
  expect(acc.people.staff_active).toBeNull();
  expect(acc.attendance_today).toBeNull();
  expect(acc.fees).not.toBeNull();

  await signIn(page, "accountant");
  await page.goto("/admin");
  await expect(page.getByTestId("admin-dashboard")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("dash-students")).toBeVisible();
  await expect(page.getByTestId("dash-fees")).toBeVisible();
  await expect(page.getByTestId("dash-staff")).toHaveCount(0);
  await expect(page.getByTestId("dash-attendance")).toHaveCount(0);
  await noSideScroll(page);

  const teacher = await token(teacherUser);
  const tea = await call("GET", "/dashboard/summary", undefined, teacher);
  expect(tea.people.students_active).not.toBeNull();
  expect(tea.people.staff_active).toBeNull();
  expect(tea.fees).toBeNull();
  expect(tea.attendance_today).not.toBeNull();

  const other = await token("principal", PW, "city-grammar");
  expect((await raw("GET", "/dashboard/summary", undefined, other, "city-grammar")).status()).toBe(403);
});

test("no current session: dashboard still loads, attendance card absent, session restored", async ({ page }) => {
  test.skip(!sessionId, "seeded school has no current session to clear");
  sql("UPDATE academic_sessions SET is_current = false WHERE is_current;");
  try {
    const principal = await token("principal", PW);
    const summary = await call("GET", "/dashboard/summary", undefined, principal);
    expect(summary.current_session).toBeNull();
    expect(summary.attendance_today).toBeNull();
    expect(summary.people.students_active).not.toBeNull();
    await signIn(page, "principal");
    await page.goto("/admin");
    await expect(page.getByTestId("admin-dashboard")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("dash-attendance")).toHaveCount(0);
    await expect(page.getByTestId("dash-students")).toBeVisible();
  } finally {
    restoreSession();
  }
  const principal = await token("principal", PW);
  expect((await call("GET", "/dashboard/summary", undefined, principal)).current_session).not.toBeNull();
});

test("flag off again: summary 403, /admin redirects, no dashboard link", async ({ page }) => {
  flag(false);
  const principal = await token("principal", PW);
  expect((await raw("GET", "/dashboard/summary", undefined, principal)).status()).toBe(403);
  await signIn(page, "principal");
  await page.goto("/admin");
  await expect(page).toHaveURL(/\/admin\/settings$/, { timeout: 30_000 });
  await expect(page.getByTestId("admin-dashboard")).toHaveCount(0);
  await page.goto("/home");
  await expect(page.getByRole("link", { name: "Dashboard" })).toHaveCount(0);
});
