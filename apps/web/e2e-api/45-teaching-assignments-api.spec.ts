import { execSync } from "node:child_process";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// M2: teaching assignments (flag teaching_assignments, pilot al-noor) at 360px:
// flag off = today's screens; flag on = office assigns a subject teacher on
// /admin/academics, the teacher sees it on My classes, office changes then
// removes it, staff profile shows Teaches, flag off hides everything again.
// Turns flags on/off and adds a class/people to al-noor: throwaway database only.
// QA_PSQL = a psql command, as in 44-staff-profile-api.spec.ts. The teaching flag
// is restored off and test data deleted afterwards; staff_profile (only needed
// to open the profile page) is restored to whatever it was before the run.

const PW = "fss-dev-pass-2026";
const OWN = "Teach-own-pass-77!";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PSQL = process.env.QA_PSQL ?? "";
const S = "al-noor";
const RUN = Date.now().toString(36);
const CLASS = `Teach Class ${RUN}`;
const SUB1 = `Teach Maths ${RUN}`;
const SUB2 = `Teach English ${RUN}`;
const NAME1 = `Teach One ${RUN}`;
const NAME2 = `Teach Two ${RUN}`;
const teacherUser = `ta-t-${RUN}`;

test.skip(!PSQL, "needs a throwaway database (QA_PSQL set)");
test.describe.configure({ mode: "serial", timeout: 180_000 });

let api: APIRequestContext;
let admin = "";
let staff1 = "";
let staff2 = "";
let sub1 = "";
let profileWasOn = false;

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
const flag = (key: string, on: boolean) =>
  sql(
    on
      ? `UPDATE feature_flags SET stage = 'pilot' WHERE key = '${key}' AND stage = 'off';` +
          `INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, '${key}' ON CONFLICT DO NOTHING;`
      : `DELETE FROM feature_flag_tenants WHERE flag_key = '${key}' AND tenant_id = current_setting('app.tenant_id')::uuid;`,
  );
const flagOff = (key: string) =>
  sql(`UPDATE feature_flags SET stage = 'off' WHERE key = '${key}' AND NOT EXISTS (SELECT 1 FROM feature_flag_tenants WHERE flag_key = '${key}');`);
const cleanup = () =>
  sql(
    `DELETE FROM teaching_assignments WHERE staff_id IN (SELECT id FROM staff WHERE name LIKE '%${RUN}%')` +
      ` OR section_id IN (SELECT s.id FROM sections s JOIN classes c ON c.id = s.class_id WHERE c.name LIKE '%${RUN}%');` +
      `DELETE FROM sections WHERE class_id IN (SELECT id FROM classes WHERE name LIKE '%${RUN}%');` +
      `DELETE FROM class_subjects WHERE class_id IN (SELECT id FROM classes WHERE name LIKE '%${RUN}%');` +
      `DELETE FROM classes WHERE name LIKE '%${RUN}%';` +
      `DELETE FROM subjects WHERE name LIKE '%${RUN}%';` +
      `DELETE FROM staff WHERE name LIKE '%${RUN}%';` +
      `DELETE FROM refresh_tokens WHERE user_id IN (SELECT id FROM users WHERE username = '${teacherUser}');` +
      `DELETE FROM user_roles WHERE user_id IN (SELECT id FROM users WHERE username = '${teacherUser}');` +
      `DELETE FROM users WHERE username = '${teacherUser}';`,
  );

test.beforeAll(async ({ playwright }) => {
  api = await playwright.request.newContext();
  admin = await token("admin", PW);
  flag("teaching_assignments", false);
  profileWasOn = sql(
    "SELECT count(*) FROM feature_flag_tenants WHERE flag_key = 'staff_profile' AND tenant_id = current_setting('app.tenant_id')::uuid;",
  ).includes("\n1");
  cleanup();
  const branch = (await call("GET", "/branches")).find((b: { is_main: boolean }) => b.is_main).id;
  const roles = (await call("GET", "/roles")) as { id: string; key: string }[];
  const user = await call("POST", "/users", { username: teacherUser, temporary_password: `${OWN}-temp` });
  await call("POST", `/users/${user.id}/roles`, { role_id: roles.find((r) => r.key === "teacher")!.id, branch_id: null });
  await call("POST", "/auth/change-password", { current_password: `${OWN}-temp`, new_password: OWN }, await token(teacherUser, `${OWN}-temp`));
  staff1 = (await call("POST", "/students/staff", { name: NAME1, branch_id: branch, user_id: user.id, designation: "Teacher" })).id;
  staff2 = (await call("POST", "/students/staff", { name: NAME2, branch_id: branch, designation: "Teacher" })).id;
  const klass = await call("POST", "/students/classes", { name: CLASS, level_order: 1, branch_id: branch });
  const section = await call("POST", "/students/sections", { name: "A", class_id: klass.id });
  sub1 = (await call("POST", "/students/subjects", { name: SUB1 })).id;
  const sub2 = (await call("POST", "/students/subjects", { name: SUB2 })).id;
  await call("PUT", `/students/classes/${klass.id}/subjects`, { subject_ids: [sub1, sub2], expected_subject_ids: [] });
  await call("PUT", `/students/sections/${section.id}/class-teacher`, { staff_id: staff1 });
});

test.afterAll(async () => {
  cleanup();
  flag("teaching_assignments", false);
  flagOff("teaching_assignments");
  if (!profileWasOn) {
    flag("staff_profile", false);
    flagOff("staff_profile");
  }
  await api.dispose();
});

async function signIn(page: Page, username: string, password = OWN) {
  await page.context().clearCookies();
  await page.goto(`/login?school=${S}`);
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/(teacher|admin\/attendance)$/, { timeout: 30_000 });
}
const noSideScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), page.url()).toBe(true);
const row = (page: Page) => page.getByTestId(`subject-teacher-${sub1}`);

test("flag off: academics unchanged, no My classes page or link", async ({ page }) => {
  flag("teaching_assignments", false);
  await signIn(page, "principal", PW);
  await page.goto("/admin/academics");
  await expect(page.locator("main")).toContainText(CLASS);
  await expect(page.getByRole("heading", { name: "Subject teachers" })).toHaveCount(0);
  await page.goto("/admin/my-classes");
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await signIn(page, teacherUser);
  await page.goto("/teacher");
  await expect(page.getByRole("link", { name: "My classes" })).toHaveCount(0);
  await page.goto("/teacher/my-classes");
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
});

test("flag on: office assigns a subject teacher; the other subject stays unassigned", async ({ page }) => {
  flag("teaching_assignments", true);
  await signIn(page, "principal", PW);
  await page.goto("/admin/academics?tab=teaching");
  await expect(row(page)).toContainText(SUB1);
  await expect(row(page)).toContainText("No teacher assigned");
  await row(page).getByRole("button", { name: "Assign teacher" }).click();
  await page.getByLabel(`Teacher for ${SUB1}`).selectOption(staff1);
  await row(page).getByRole("button", { name: "Save teacher" }).click();
  await expect(row(page)).toContainText(NAME1);
  await expect(page.locator("main")).toContainText("1 still need a teacher");
  await noSideScroll(page);
});

test("teacher sees own classes read-only, class-teacher badge and subject together", async ({ page }) => {
  await signIn(page, teacherUser);
  await page.goto("/teacher");
  await page.getByRole("link", { name: "My classes" }).click();
  await expect(page).toHaveURL(/\/teacher\/my-classes$/);
  const card = page.getByTestId("my-class-card").filter({ hasText: CLASS });
  await expect(card).toContainText(`${CLASS} - A`);
  await expect(card).toContainText("Class teacher");
  await expect(card).toContainText(SUB1);
  await expect(card).not.toContainText(SUB2);
  await expect(page.getByRole("button", { name: /Assign|Change|Remove/ })).toHaveCount(0);
  await noSideScroll(page);
});

test("office changes the teacher (confirm first); profile Teaches follows, first teacher loses the subject", async ({ page }) => {
  flag("staff_profile", true);
  await signIn(page, "principal", PW);
  await page.goto("/admin/academics?tab=teaching");
  await row(page).getByRole("button", { name: "Change" }).click();
  await page.getByLabel(`Teacher for ${SUB1}`).selectOption(staff2);
  await row(page).getByRole("button", { name: "Save teacher" }).click();
  await expect(row(page).getByRole("alert")).toContainText(`Replace ${NAME1}`);
  await row(page).getByRole("button", { name: "Yes, do it" }).click();
  await expect(row(page)).toContainText(NAME2);

  await page.goto(`/admin/staff/${staff2}`);
  await expect(page.locator("main")).toContainText("Teaches");
  await expect(page.locator("main")).toContainText(`${SUB1} · ${CLASS} - A`);
  await noSideScroll(page);

  await signIn(page, teacherUser);
  await page.goto("/teacher/my-classes");
  const card = page.getByTestId("my-class-card").filter({ hasText: CLASS });
  await expect(card).toContainText("Class teacher");
  await expect(card).not.toContainText(SUB1);
});

test("office removes the teacher (confirm first); flag off hides everything again", async ({ page }) => {
  await signIn(page, "principal", PW);
  await page.goto("/admin/academics?tab=teaching");
  await row(page).getByRole("button", { name: "Remove" }).click();
  await expect(row(page).getByRole("alert")).toContainText(`Remove ${NAME2} as the ${SUB1} teacher?`);
  await row(page).getByRole("button", { name: "Yes, do it" }).click();
  await expect(row(page)).toContainText("No teacher assigned");
  await noSideScroll(page);

  flag("teaching_assignments", false);
  await page.goto("/admin/academics");
  await expect(page.getByRole("heading", { name: "Subject teachers" })).toHaveCount(0);
  await page.goto("/admin/my-classes");
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
});
