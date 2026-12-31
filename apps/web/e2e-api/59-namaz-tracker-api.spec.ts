import { execSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// Phase 2: namaz tracker (module namaz + flag namaz_tracker, pilot al-noor,
// parent also needs parent_portal) at 360px: flag off = APIs 403, no links,
// routes 404; pilot on = parent marks prayers for today (seeded complete
// yesterday + today via API so the streak reads "Keep going"), week/month
// grids, gentle summary, clear + re-mark; teacher sees the plain disabled
// message until the office turns the summary on, then a suppressed card
// (one participating family is below the five-family privacy floor, so no
// totals and never the child's name); flag off hides everything again. Turns the
// flag/module on/off on al-noor, relinks one staff record to a temp teacher
// login and creates QA namaz rows (all restored or deleted afterwards):
// throwaway database only. QA_PSQL = a psql command, as in 49-diary-api.spec.ts.

const PW = "fss-dev-pass-2026";
const OWN = "Namaz-own-pass-77!";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PSQL = process.env.QA_PSQL ?? "";
const SHOTS = process.env.SCREENSHOT_DIR ?? "";
const S = "al-noor";
const RUN = Date.now().toString(36);
const teacherUser = `namaz-t-${RUN}`;
const PRAYERS = ["fajr", "zuhr", "asr", "maghrib", "isha"];

test.skip(!PSQL, "needs a throwaway database (QA_PSQL set)");
test.describe.configure({ mode: "serial", timeout: 240_000 });

let api: APIRequestContext;
let admin = "";
let modulePrior: boolean | null = null;
let settingsPrior = "";
let staffId = "";
let staffUserPrior = "";
let child = { id: "", name: "" };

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
  (await (await raw("POST", "/auth/login", { username, password }, "", school)).json()).access_token as string;
const sql = (statement: string) =>
  execSync(`${PSQL} -v ON_ERROR_STOP=1 -tA`, {
    input: `SET app.user_id = '00000000-0000-0000-0000-000000000000';\nSELECT set_config('app.tenant_id', id::text, false) FROM tenants WHERE slug = '${S}';\n${statement}`,
  }).toString();
const lastLine = (out: string) => out.trim().split("\n").pop()?.trim() ?? "";
const flag = (on: boolean) =>
  sql(
    on
      ? `UPDATE feature_flags SET stage = 'pilot' WHERE key = 'namaz_tracker' AND stage = 'off';` +
          `INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, 'namaz_tracker' ON CONFLICT DO NOTHING;` +
          `INSERT INTO tenant_modules (tenant_id, module_key, enabled) SELECT current_setting('app.tenant_id')::uuid, 'namaz', true ON CONFLICT (tenant_id, module_key) DO UPDATE SET enabled = true;`
      : `DELETE FROM feature_flag_tenants WHERE flag_key = 'namaz_tracker' AND tenant_id = current_setting('app.tenant_id')::uuid;`,
  );
const flagOff = () =>
  sql(`UPDATE feature_flags SET stage = 'off' WHERE key = 'namaz_tracker' AND NOT EXISTS (SELECT 1 FROM feature_flag_tenants WHERE flag_key = 'namaz_tracker');`);
const restoreModule = () => {
  if (modulePrior === null) sql(`DELETE FROM tenant_modules WHERE module_key = 'namaz' AND tenant_id = current_setting('app.tenant_id')::uuid;`);
  else sql(`UPDATE tenant_modules SET enabled = ${modulePrior} WHERE module_key = 'namaz' AND tenant_id = current_setting('app.tenant_id')::uuid;`);
};
const cleanup = () => {
  if (staffId) sql(`UPDATE staff SET user_id = ${staffUserPrior ? `'${staffUserPrior}'` : "NULL"} WHERE id = '${staffId}';`);
  sql(
    // Namaz rows on the pilot school are this spec's QA rows (the feature
    // ships flag-off). Settings go back to the captured prior state.
    `DELETE FROM namaz_logs;` +
      (settingsPrior
        ? `INSERT INTO namaz_settings (tenant_id, teacher_summary_enabled) SELECT current_setting('app.tenant_id')::uuid, ${settingsPrior === "t"} ON CONFLICT (tenant_id) DO UPDATE SET teacher_summary_enabled = ${settingsPrior === "t"};`
        : `DELETE FROM namaz_settings;`) +
      `DELETE FROM refresh_tokens WHERE user_id IN (SELECT id FROM users WHERE username = '${teacherUser}');` +
      `DELETE FROM user_roles WHERE user_id IN (SELECT id FROM users WHERE username = '${teacherUser}');` +
      `DELETE FROM users WHERE username = '${teacherUser}';`,
  );
};

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  // Settle first: without this the teacher-disabled shot captured the
  // loading skeleton even after its text assertion passed (QA).
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}

test.beforeAll(async ({ playwright }) => {
  api = await playwright.request.newContext();
  admin = await token("admin", PW);
  flag(false);
  flagOff();
  // sql() also prints the set_config tenant id, so an empty SELECT's last
  // line is that id, not "": only a t/f value counts as a prior value.
  const prior = lastLine(sql(`SELECT enabled FROM tenant_modules WHERE module_key = 'namaz';`));
  modulePrior = prior === "t" || prior === "true" ? true : prior === "f" || prior === "false" ? false : null;
  const settings = lastLine(sql(`SELECT teacher_summary_enabled FROM namaz_settings;`));
  settingsPrior = settings === "t" || settings === "f" ? settings : "";
  cleanup();

  const parent = await token("parent", PW);
  const children = (await call("GET", "/parent/children", undefined, parent)) as {
    id: string; first_name: string; last_name: string | null; class_name: string | null; section_name: string | null;
  }[];
  const enrolled = children.find((c) => c.class_name && c.section_name);
  expect(enrolled, "seeded parent has an enrolled child").toBeTruthy();
  child = { id: enrolled!.id, name: [enrolled!.first_name, enrolled!.last_name].filter(Boolean).join(" ") };

  const classes = (await call("GET", "/students/classes")) as { id: string; name: string }[];
  const sections = (await call("GET", "/students/sections")) as {
    id: string; name: string; class_id: string; class_teacher_id: string | null;
  }[];
  const cls = classes.find((c) => c.name === enrolled!.class_name)!;
  const section = sections.find((s) => s.class_id === cls.id && s.name === enrolled!.section_name)!;
  expect(section.class_teacher_id, "the child's section has a class teacher").toBeTruthy();
  staffId = section.class_teacher_id!;
  const staffUser = lastLine(sql(`SELECT coalesce(user_id::text, 'NULL') FROM staff WHERE id = '${staffId}';`));
  staffUserPrior = staffUser === "NULL" ? "" : staffUser;

  const roles = (await call("GET", "/roles")) as { id: string; key: string }[];
  const user = await call("POST", "/users", { username: teacherUser, temporary_password: `${OWN}-temp` });
  await call("POST", `/users/${user.id}/roles`, { role_id: roles.find((r) => r.key === "teacher")!.id, branch_id: null });
  await call("POST", "/auth/change-password", { current_password: `${OWN}-temp`, new_password: OWN }, await token(teacherUser, `${OWN}-temp`));
  await call("PATCH", `/students/staff/${staffId}`, { user_id: user.id });
});

test.afterAll(async () => {
  try {
    cleanup();
  } finally {
    flag(false);
    flagOff();
    restoreModule();
    await api.dispose();
  }
});

async function signIn(page: Page, username: string, password = PW) {
  await page.context().clearCookies();
  await page.goto(`/login?school=${S}`);
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/(parent|teacher|admin\/attendance)$/, { timeout: 30_000 });
}
const noSideScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), page.url()).toBe(true);

test("flag off: APIs 403, no links, namaz routes 404", async ({ page }) => {
  flag(false);
  expect((await raw("GET", "/namaz/settings")).status()).toBe(403);
  expect((await raw("GET", "/namaz/class-summary")).status()).toBe(403);
  const parent = await token("parent", PW);
  expect((await raw("GET", `/parent/children/${child.id}/namaz`, undefined, parent)).status()).toBe(403);

  await signIn(page, "parent");
  await expect(page.getByRole("link", { name: "Namaz tracker", exact: true })).toHaveCount(0);
  await page.goto("/parent/namaz");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });

  await signIn(page, teacherUser, OWN);
  await page.goto("/teacher/namaz");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });

  await signIn(page, "admin");
  await page.goto("/admin/namaz");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
});

test("pilot parent logs prayers, sees week/month, summary and streak, clears", async ({ page }) => {
  flag(true);
  const parent = await token("parent", PW);
  // Seed complete days yesterday + today so the streak is at least 2 whatever
  // the weekday; the summary API names the school's today.
  const summary = await call("GET", `/parent/children/${child.id}/namaz/summary`, undefined, parent);
  const today = summary.today as string;
  const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  for (const date of [yesterday, today]) {
    // log_date in the body, never the URL path.
    await call("PUT", `/parent/children/${child.id}/namaz`, {
      log_date: date,
      entries: PRAYERS.map((prayer) => ({ prayer, status: "prayed" })),
    }, parent);
  }
  const seeded = await call("GET", `/parent/children/${child.id}/namaz/summary`, undefined, parent);
  expect(seeded.current_streak_days).toBeGreaterThanOrEqual(2);
  expect(seeded.days_logged_this_week).toBeGreaterThanOrEqual(1);

  await signIn(page, "parent");
  await page.goto(`/parent/namaz?child=${child.id}`);
  await expect(page.getByRole("heading", { name: "Namaz tracker", exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("namaz-summary")).toContainText("Prayers recorded");
  await expect(page.getByTestId("namaz-streak-line")).toContainText("Keep going");
  await expect(page.getByTestId("namaz-grid")).toBeVisible();
  await expect(page.getByRole("button", { name: "Fajr: Prayed", exact: true })).toHaveAttribute("aria-pressed", "true");
  await noSideScroll(page);
  await shot(page, "01-parent-week-360");

  // Month view keeps the same day card.
  await page.getByRole("link", { name: "Month", exact: true }).click();
  await expect(page).toHaveURL(/period=month/, { timeout: 30_000 });
  await expect(page.getByTestId("namaz-day-card")).toBeVisible();
  await noSideScroll(page);
  await shot(page, "02-parent-month-360");
  await page.getByRole("link", { name: "Week", exact: true }).click();
  await expect(page).toHaveURL(/period=week/, { timeout: 30_000 });

  // Clear Fajr, then mark it prayed again through the toggle.
  await page.getByRole("button", { name: /^Clear Fajr/ }).click();
  await expect(page.getByRole("button", { name: "Fajr: Prayed", exact: true })).toHaveAttribute("aria-pressed", "false", { timeout: 30_000 });
  await page.getByRole("button", { name: "Fajr: Prayed", exact: true }).click();
  await expect(page.getByRole("button", { name: "Fajr: Prayed", exact: true })).toHaveAttribute("aria-pressed", "true", { timeout: 30_000 });
  // Clear + re-mark shows one "Saved" note, not one per form (QA fix).
  await expect(page.getByText("Saved", { exact: true })).toHaveCount(1);
  await shot(page, "03-parent-today-360");
});

test("teacher summary: disabled message, office turns it on, small cohort suppressed", async ({ page }) => {
  // Default off (cleanup removed the settings row): plain message, no cards.
  const teacher = await token(teacherUser, OWN);
  expect((await raw("GET", "/namaz/class-summary", undefined, teacher)).status()).toBe(403);
  await signIn(page, teacherUser, OWN);
  await page.goto("/teacher/namaz");
  await expect(page.getByTestId("namaz-teacher-disabled")).toContainText(
    "Your school has not switched on the class summary for teachers.",
    { timeout: 30_000 },
  );
  await expect(page.getByTestId("namaz-section-summary")).toHaveCount(0);
  await noSideScroll(page);
  await shot(page, "04-teacher-disabled-360");

  await signIn(page, "admin");
  await page.goto("/admin/namaz");
  await expect(page.getByRole("heading", { name: "Teacher class summary" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("namaz-settings")).toContainText("No teacher ever sees an individual child's record");
  await page.getByRole("button", { name: "Turn on teacher summary", exact: true }).click();
  await expect(page.getByText(/Teacher summary is on/)).toBeVisible({ timeout: 30_000 });
  await noSideScroll(page);
  await shot(page, "05-office-settings-360");

  await signIn(page, teacherUser, OWN);
  await page.goto("/teacher/namaz");
  const card = page.getByTestId("namaz-section-summary").first();
  await expect(card).toBeVisible({ timeout: 30_000 });
  // Only this spec's one family is taking part (< 5): totals are hidden.
  await expect(card).toContainText("Too few families taking part to show totals privately.");
  await expect(card).not.toContainText("Families taking part");
  await expect(card).not.toContainText("Prayers recorded this week");
  await expect(page.getByText(child.name, { exact: false })).toHaveCount(0); // aggregate only
  await noSideScroll(page);
  await shot(page, "06-teacher-aggregate-360");
});

test("flag off hides everything again", async ({ page }) => {
  flag(false);
  expect((await raw("GET", "/namaz/settings")).status()).toBe(403);
  await signIn(page, "parent");
  await page.goto("/parent/namaz");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
  await signIn(page, "admin");
  await page.goto("/admin/namaz");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
});
