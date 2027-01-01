import { execSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// Spec 60 (API mode): grouped sidebar shell + password eye + academics tabs
// + Teachers/Staff + assigned classes against the real stack (migration
// 0045). Mock spec e2e/60 covers the prototype; this one proves the wired
// screens: nested children, active group, collapse, mobile drawer, topbar
// search/bell/breadcrumbs, eye on login/change/reset + temp-password
// display, academics tabs/stepper/Add/class->sections, staff easy-open and
// Assigned classes add/remove (class teacher + subject, flag-gated).
// Creates QA class/subject/staff/user rows on al-noor and removes them;
// teaching_assignments/staff_profile/announcements flags+module restored.
// Throwaway database only. QA_PSQL = a psql command, as in 59.

const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PSQL = process.env.QA_PSQL ?? "";
const SHOTS =
  process.env.UI_SHELL_SHOTS ?? `${process.env.HOME}/workspace/AR-LMS-v2-screenshots/ui-shell`;
const S = "al-noor";
const RUN = Date.now().toString(36);
const CLASS = `QA Shell Class ${RUN}`;
const SUBJECT = `QA Shell Subject ${RUN}`;
const STAFF = `QA Shell Teacher ${RUN}`;
const qaUser = `shell-${RUN}`;

test.skip(!PSQL, "needs a throwaway database (QA_PSQL set)");
test.describe.configure({ mode: "serial", timeout: 240_000 });

let api: APIRequestContext;
let admin = "";
let staffId = "";
let sectionId = "";
let subjectId = "";
const prior: Record<string, boolean> = {};
let announcementsModulePrior: boolean | null = null;

async function raw(method: string, path: string, data?: unknown, token = admin) {
  return api.fetch(`${API}/api/v1${path}`, {
    method,
    data,
    headers: { "X-Tenant": S, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
}
async function call(method: string, path: string, data?: unknown, token = admin) {
  const res = await raw(method, path, data, token);
  expect(res.ok(), `${method} ${path}: ${res.status()} ${await res.text()}`).toBe(true);
  return res.status() === 204 ? null : res.json();
}
const token = async (username: string, password = PW) =>
  (await (await raw("POST", "/auth/login", { username, password }, "")).json())
    .access_token as string;
const sql = (statement: string) =>
  execSync(`${PSQL} -v ON_ERROR_STOP=1 -tA`, {
    input: `SET app.user_id = '00000000-0000-0000-0000-000000000000';\nSELECT set_config('app.tenant_id', id::text, false) FROM tenants WHERE slug = '${S}';\n${statement}`,
  }).toString();
const lastLine = (out: string) => out.trim().split("\n").pop()?.trim() ?? "";
const flagOn = (key: string) =>
  sql(
    `UPDATE feature_flags SET stage = 'pilot' WHERE key = '${key}' AND stage = 'off';` +
      `INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, '${key}' ON CONFLICT DO NOTHING;`,
  );
const flagRestore = (key: string) => {
  if (!prior[key]) {
    sql(
      `DELETE FROM feature_flag_tenants WHERE flag_key = '${key}' AND tenant_id = current_setting('app.tenant_id')::uuid;` +
        `UPDATE feature_flags SET stage = 'off' WHERE key = '${key}' AND NOT EXISTS (SELECT 1 FROM feature_flag_tenants WHERE flag_key = '${key}');`,
    );
  }
};
const cleanup = () =>
  sql(
    `DELETE FROM teaching_assignments WHERE staff_id IN (SELECT id FROM staff WHERE name LIKE '%${RUN}%')` +
      ` OR section_id IN (SELECT s.id FROM sections s JOIN classes c ON c.id = s.class_id WHERE c.name LIKE '%${RUN}%');` +
      `UPDATE sections SET class_teacher_id = NULL WHERE class_teacher_id IN (SELECT id FROM staff WHERE name LIKE '%${RUN}%');` +
      `DELETE FROM sections WHERE class_id IN (SELECT id FROM classes WHERE name LIKE '%${RUN}%');` +
      `DELETE FROM class_subjects WHERE class_id IN (SELECT id FROM classes WHERE name LIKE '%${RUN}%');` +
      `DELETE FROM classes WHERE name LIKE '%${RUN}%';` +
      `DELETE FROM subjects WHERE name LIKE '%${RUN}%';` +
      `DELETE FROM staff WHERE name LIKE '%${RUN}%';` +
      `DELETE FROM refresh_tokens WHERE user_id IN (SELECT id FROM users WHERE username LIKE '%${RUN}%');` +
      `DELETE FROM user_roles WHERE user_id IN (SELECT id FROM users WHERE username LIKE '%${RUN}%');` +
      `DELETE FROM users WHERE username LIKE '%${RUN}%';`,
  );

test.beforeAll(async ({ playwright }) => {
  api = await playwright.request.newContext();
  admin = await token("admin");
  for (const key of ["teaching_assignments", "staff_profile", "announcements"]) {
    prior[key] =
      lastLine(
        sql(
          `SELECT count(*) FROM feature_flag_tenants WHERE flag_key = '${key}' AND tenant_id = current_setting('app.tenant_id')::uuid;`,
        ),
      ) === "1";
  }
  const mod = lastLine(
    sql(`SELECT enabled FROM tenant_modules WHERE module_key = 'announcements';`),
  );
  announcementsModulePrior = mod === "t" ? true : mod === "f" ? false : null;
  cleanup();
  const branch = (await call("GET", "/branches")).find(
    (b: { is_main: boolean }) => b.is_main,
  ).id;
  staffId = (
    await call("POST", "/students/staff", {
      name: STAFF,
      branch_id: branch,
      designation: "Teacher",
    })
  ).id;
  const klass = await call("POST", "/students/classes", {
    name: CLASS,
    level_order: 99,
    branch_id: branch,
  });
  sectionId = (await call("POST", "/students/sections", { name: "QA", class_id: klass.id })).id;
  subjectId = (await call("POST", "/students/subjects", { name: SUBJECT })).id;
  await call("PUT", `/students/classes/${klass.id}/subjects`, { subject_ids: [subjectId], expected_subject_ids: [] });
});

test.afterAll(async () => {
  try {
    cleanup();
    for (const key of Object.keys(prior)) flagRestore(key);
    if (announcementsModulePrior === null)
      sql(`DELETE FROM tenant_modules WHERE module_key = 'announcements';`);
    else
      sql(
        `UPDATE tenant_modules SET enabled = ${announcementsModulePrior} WHERE module_key = 'announcements';`,
      );
  } finally {
    await api.dispose();
  }
});

async function signIn(page: Page, username = "admin", password = PW) {
  await page.context().clearCookies();
  await page.goto(`/login?school=${S}`);
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/(parent|admin\/attendance)$/, { timeout: 30_000 });
}
const nav = (page: Page) =>
  page.getByRole("navigation", { name: "Main menu" }).filter({ visible: true });
const noSideScroll = async (page: Page) =>
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    page.url(),
  ).toBe(true);
async function shot(page: Page, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
}
async function eyeToggles(page: Page, label: string) {
  const field = page.getByLabel(label, { exact: true });
  await expect(field).toHaveAttribute("type", "password");
  const eye = field.locator(
    'xpath=following-sibling::button[@data-testid="password-eye"]',
  );
  await eye.click();
  await expect(field).toHaveAttribute("type", "text");
  await expect(eye).toHaveAttribute("aria-label", "Hide password");
  await eye.click();
  await expect(field).toHaveAttribute("type", "password");
}

test("password eye: login, reset and change-password fields all toggle", async ({ page }) => {
  await page.context().clearCookies();
  await page.goto(`/login?school=${S}`);
  await page.getByLabel("Password", { exact: true }).fill(PW);
  await shot(page, "07-login-eye-hidden");
  await eyeToggles(page, "Password");
  // Shown state shot (value visible only because the eye was tapped).
  await page
    .getByLabel("Password", { exact: true })
    .locator('xpath=following-sibling::button[@data-testid="password-eye"]')
    .click();
  await shot(page, "08-login-eye-shown");
  await noSideScroll(page);

  await page.goto(`/reset-password?school=${S}&token=qa-invalid-token`);
  await eyeToggles(page, "New password");
  await eyeToggles(page, "Repeat new password");

  await signIn(page);
  await page.goto("/change-password");
  await eyeToggles(page, "Current password");
  await eyeToggles(page, "New password");
  await eyeToggles(page, "Repeat new password");
  await noSideScroll(page);
});

test("temp-password display has an eye (create user, then cleaned up)", async ({ page }) => {
  await signIn(page);
  await page.goto("/admin/settings/users/new");
  await page.getByLabel(/Username/).fill(qaUser);
  await page.getByRole("button", { name: /Create user/ }).click();
  const secret = page.getByTestId("temp-password");
  await expect(secret).toBeVisible({ timeout: 30_000 });
  const value = (await secret.textContent())?.trim() ?? "";
  expect(value.length).toBeGreaterThanOrEqual(8);
  await page.getByTestId("password-eye").filter({ visible: true }).last().click();
  await expect(secret).not.toContainText(value);
  await page.getByTestId("password-eye").filter({ visible: true }).last().click();
  await expect(secret).toContainText(value);
});

test("desktop shell: nested groups, active state, search, bell, breadcrumbs, collapse", async ({
  page,
}) => {
  // Bell needs an allowed notices item: announcements module + flag on.
  flagOn("announcements");
  sql(
    `INSERT INTO tenant_modules (tenant_id, module_key, enabled) SELECT current_setting('app.tenant_id')::uuid, 'announcements', true ON CONFLICT (tenant_id, module_key) DO UPDATE SET enabled = true;`,
  );
  await page.setViewportSize({ width: 1280, height: 800 });
  await signIn(page);
  await page.goto("/admin");
  const sidebar = page.getByTestId("shell-sidebar");
  await expect(sidebar).toBeVisible();
  await expect(sidebar).toContainText("Al-Noor");
  // Students & staff group expands to nested children incl. Teachers + Staff.
  await nav(page).getByRole("button", { name: /Students & staff/ }).click();
  await expect(nav(page).getByRole("button", { name: /Students & staff/ })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await expect(nav(page).getByRole("link", { name: "Teachers", exact: true })).toBeVisible();
  await expect(nav(page).getByRole("link", { name: "Staff", exact: true })).toBeVisible();
  await expect(nav(page).getByRole("link", { name: "Students", exact: true })).toBeVisible();
  await shot(page, "01-admin-desktop-expanded");

  // Topbar bell links to announcements; search navigates; breadcrumbs follow.
  await expect(page.getByRole("link", { name: /Notifications/ })).toBeVisible();
  await page.getByLabel("Search menu and features").fill("classes");
  await page.getByRole("option", { name: /Classes/ }).first().click();
  await expect(page).toHaveURL(/\/admin\/academics/, { timeout: 30_000 });
  const crumbs = page.getByRole("navigation", { name: "Breadcrumb" });
  await expect(crumbs).toContainText("Classes & study");
  // Active group auto-expanded for the route.
  await expect(nav(page).getByRole("button", { name: /Classes & study/ })).toHaveAttribute(
    "aria-expanded",
    "true",
  );

  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  await expect(page.getByRole("button", { name: "Expand sidebar" })).toBeVisible();
  await shot(page, "02-admin-desktop-collapsed");
  await page.getByRole("button", { name: "Expand sidebar" }).click();
  await expect(nav(page).getByRole("button", { name: /Students & staff/ })).toBeVisible();
  await noSideScroll(page);
});

test("mobile drawer: overlay, group expand, navigate closes, no overflow", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await signIn(page);
  await page.goto("/admin");
  await expect(page.getByTestId("shell-sidebar")).toBeHidden();
  await page.getByRole("button", { name: "Open menu" }).click();
  const drawer = page.getByTestId("shell-drawer");
  await expect(drawer).toBeVisible();
  await nav(page).getByRole("button", { name: /Students & staff/ }).click();
  await expect(nav(page).getByRole("link", { name: "Teachers", exact: true })).toBeVisible();
  await noSideScroll(page);
  await shot(page, "03-admin-mobile-drawer-360");
  await nav(page).getByRole("link", { name: "Teachers", exact: true }).click();
  await expect(page).toHaveURL(/tab=teaching/, { timeout: 30_000 });
  await expect(drawer).toBeHidden();
  await noSideScroll(page);
  await shot(page, "04-admin-mobile-teachers-360");
});

test("academics tabs, stepper, one Add per tab, class opens its sections", async ({ page }) => {
  flagOn("teaching_assignments");
  await page.setViewportSize({ width: 1280, height: 800 });
  await signIn(page);
  await page.goto("/admin/academics?tab=classes");
  await expect(page.getByRole("heading", { name: "Classes and subjects" })).toBeVisible({
    timeout: 30_000,
  });
  for (const tab of ["Classes", "Sections", "Subjects", "Teachers"])
    await expect(page.getByRole("link", { name: tab, exact: true }).first()).toBeVisible();
  await expect(page.getByText("Setup order")).toBeVisible();
  for (const step of ["Session", "Class", "Section", "Subject", "Teacher"])
    await expect(page.locator("main")).toContainText(step);
  await expect(page.locator("main")).toContainText(CLASS);
  await shot(page, "09-academics-classes-desktop");

  // Add expands the one form for the tab (not submitted: QA class exists).
  await page.locator("summary", { hasText: "Add a class" }).click();
  await expect(page.getByLabel("Class name")).toBeVisible();
  await expect(page.getByLabel(/Grade order/)).toBeVisible();

  // Class card -> its sections.
  await page
    .getByRole("heading", { name: CLASS })
    .locator(
      'xpath=ancestor::*[.//a[contains(normalize-space(.), "Open sections")]][1]' +
        '//a[contains(normalize-space(.), "Open sections")]',
    )
    .first()
    .click();
  await expect(page).toHaveURL(/tab=sections/, { timeout: 30_000 });
  await expect(page.locator("main")).toContainText(CLASS);
  await shot(page, "10-academics-sections-desktop");

  await page.goto("/admin/academics?tab=subjects");
  await expect(page.locator("main")).toContainText(SUBJECT);
  await shot(page, "11-academics-subjects-desktop");
  await page.goto("/admin/academics?tab=teaching");
  await expect(page.locator("main")).toContainText(SUBJECT);
  await shot(page, "12-academics-teaching-desktop");

  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto("/admin/academics?tab=classes");
  await expect(page.locator("main")).toContainText(CLASS, { timeout: 30_000 });
  await noSideScroll(page);
  await shot(page, "13-academics-classes-360");
  await page.goto("/admin/academics?tab=sections");
  await noSideScroll(page);
  await shot(page, "14-academics-sections-360");
});

test("staff easy-open + Assigned classes add/remove (class teacher + subject)", async ({
  page,
}) => {
  flagOn("staff_profile");
  flagOn("teaching_assignments");
  await page.setViewportSize({ width: 360, height: 800 });
  await signIn(page);
  await page.goto(`/admin/staff?q=${encodeURIComponent(STAFF)}`);
  await expect(page.locator("main")).toContainText(STAFF, { timeout: 30_000 });
  await noSideScroll(page);
  await shot(page, "17-staff-list-360");
  // Explicit View button opens the profile (whole row is a link too).
  await expect(page.getByText("View", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: `View profile of ${STAFF}` }).click();
  await expect(page).toHaveURL(new RegExp(`/admin/staff/${staffId}`), { timeout: 30_000 });
  await expect(page.getByText("Assigned classes")).toBeVisible();

  // Add as class teacher of the QA section.
  await page.getByLabel("Make class teacher of a section").selectOption(sectionId);
  await page
    .locator("form", { has: page.getByLabel("Make class teacher of a section") })
    .getByRole("button", { name: "Assign class teacher", exact: true })
    .click();
  await expect(page.locator("main")).toContainText(`${CLASS} - QA`, { timeout: 30_000 });

  // Add subject assignment.
  await page.getByLabel("Section", { exact: true }).selectOption(sectionId);
  await page.getByLabel("Subject", { exact: true }).selectOption(subjectId);
  await page
    .locator("form", { has: page.getByLabel("Subject", { exact: true }) })
    .getByRole("button", { name: "Assign subject teacher", exact: true })
    .click();
  await expect(page.locator("main")).toContainText(`${SUBJECT} · ${CLASS} - QA`, {
    timeout: 30_000,
  });
  await shot(page, "16-staff-assigned-classes-360");
  await noSideScroll(page);

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.reload();
  await expect(page.getByText("Assigned classes")).toBeVisible({ timeout: 30_000 });
  await shot(page, "15-staff-assigned-classes-desktop");

  // Remove both (confirm first).
  for (let i = 0; i < 2; i++) {
    await page.getByRole("button", { name: "Remove", exact: true }).first().click();
    const confirm = page
      .getByRole("button", { name: /Tap again to confirm|Yes/ })
      .first();
    await expect(confirm).toBeVisible({ timeout: 10_000 });
    await confirm.click();
    await page.waitForLoadState("networkidle").catch(() => {});
  }
  await expect(page.locator("main")).not.toContainText(`${SUBJECT} · ${CLASS} - QA`, {
    timeout: 30_000,
  });
  const sections = (await call("GET", "/students/sections")) as {
    id: string;
    class_teacher_id: string | null;
  }[];
  expect(sections.find((s) => s.id === sectionId)?.class_teacher_id).not.toBe(staffId);
});

test("flag/permission gating: teaching flag off hides subject assignments, class teacher stays", async ({
  page,
}) => {
  flagRestore("teaching_assignments");
  flagOn("staff_profile");
  await signIn(page);
  await page.goto(`/admin/staff/${staffId}`);
  await expect(page.getByText("Assigned classes")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("main")).toContainText(
    "Subject assignments are not switched on for your school yet",
  );
  await expect(page.getByLabel("Make class teacher of a section")).toBeVisible();
  // Parent login (no office permissions) cannot open the academics page.
  await signIn(page, "parent");
  await page.goto("/admin/academics");
  await expect(page).not.toHaveURL(/\/admin\/academics/);
});
