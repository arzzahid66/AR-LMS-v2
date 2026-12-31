import { execSync } from "node:child_process";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// M5: announcements (flag announcements on top of the announcements module,
// pilot al-noor) at 360px: flag off = APIs 403, no links, routes 404; pilot on
// = office posts school-wide / section / scheduled through the form, the
// section's class teacher sees school-wide + section in /mine (scheduled
// hidden), a parent sees the section notice only for the child in that
// section (home card + per-child list, scheduled hidden), a view-only login
// reads but cannot post; flag off hides everything again.
// Turns the flag/module on/off on al-noor, relinks one staff record to a temp
// teacher login and creates temp users/role/announcements (all restored or
// deleted afterwards): throwaway database only.
// QA_PSQL = a psql command, as in 46-admin-dashboard-api.spec.ts.

const PW = "fss-dev-pass-2026";
const OWN = "Ann-own-pass-77!";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PSQL = process.env.QA_PSQL ?? "";
const S = "al-noor";
const RUN = Date.now().toString(36);
const teacherUser = `ann-t-${RUN}`;
const viewerUser = `ann-v-${RUN}`;
const viewerRole = `ann_view_${RUN}`;
const SCHOOL_WIDE = `QA school notice ${RUN}`;
const SECTION = `QA section notice ${RUN}`;
const SCHEDULED = `QA scheduled notice ${RUN}`;

test.skip(!PSQL, "needs a throwaway database (QA_PSQL set)");
test.describe.configure({ mode: "serial", timeout: 180_000 });

let api: APIRequestContext;
let admin = "";
let modulePrior: boolean | null = null; // null = no tenant_modules row before
let staffId = "";
let staffUserPrior = "";
let sectionId = "";
let childIn: { id: string; name: string } | null = null;
let childOut: { id: string; name: string } | null = null;
const madeIds: string[] = [];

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
const lastLine = (out: string) => out.trim().split("\n").pop()?.trim() ?? "";
const flag = (on: boolean) =>
  sql(
    on
      ? `UPDATE feature_flags SET stage = 'pilot' WHERE key = 'announcements' AND stage = 'off';` +
          `INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, 'announcements' ON CONFLICT DO NOTHING;` +
          `INSERT INTO tenant_modules (tenant_id, module_key, enabled) SELECT current_setting('app.tenant_id')::uuid, 'announcements', true ON CONFLICT (tenant_id, module_key) DO UPDATE SET enabled = true;`
      : `DELETE FROM feature_flag_tenants WHERE flag_key = 'announcements' AND tenant_id = current_setting('app.tenant_id')::uuid;`,
  );
const flagOff = () =>
  sql(`UPDATE feature_flags SET stage = 'off' WHERE key = 'announcements' AND NOT EXISTS (SELECT 1 FROM feature_flag_tenants WHERE flag_key = 'announcements');`);
const restoreModule = () => {
  if (modulePrior === null)
    sql(`DELETE FROM tenant_modules WHERE module_key = 'announcements' AND tenant_id = current_setting('app.tenant_id')::uuid;`);
  else
    sql(`UPDATE tenant_modules SET enabled = ${modulePrior} WHERE module_key = 'announcements' AND tenant_id = current_setting('app.tenant_id')::uuid;`);
};
const cleanup = () => {
  if (staffId)
    sql(`UPDATE staff SET user_id = ${staffUserPrior ? `'${staffUserPrior}'` : "NULL"} WHERE id = '${staffId}';`);
  sql(
    `DELETE FROM announcements WHERE tenant_id = current_setting('app.tenant_id')::uuid AND title LIKE 'QA % notice ${RUN}';` +
      `DELETE FROM refresh_tokens WHERE user_id IN (SELECT id FROM users WHERE username IN ('${teacherUser}', '${viewerUser}'));` +
      `DELETE FROM user_roles WHERE user_id IN (SELECT id FROM users WHERE username IN ('${teacherUser}', '${viewerUser}'));` +
      `DELETE FROM users WHERE username IN ('${teacherUser}', '${viewerUser}');` +
      `DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE key = '${viewerRole}');` +
      `DELETE FROM roles WHERE key = '${viewerRole}';`,
  );
};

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
  flagOff();
  const prior = lastLine(sql(`SELECT enabled FROM tenant_modules WHERE module_key = 'announcements';`));
  modulePrior = prior === "" ? null : prior === "t" || prior === "true";
  cleanup();

  // The seeded parent's children decide the section under test: one child in
  // it, a sibling outside it (seed shape checked, not assumed).
  const parent = await token("parent", PW);
  const children = (await call("GET", "/parent/children", undefined, parent)) as {
    id: string; first_name: string; last_name: string | null;
    class_name: string | null; section_name: string | null;
  }[];
  const enrolled = children.filter((c) => c.class_name && c.section_name);
  expect(enrolled.length, "seeded parent has two enrolled children").toBeGreaterThanOrEqual(2);
  const first = enrolled[0]!;
  const sibling = enrolled.find((c) => c.class_name !== first.class_name || c.section_name !== first.section_name);
  expect(sibling, "seeded parent has a child outside the first child's section").toBeTruthy();
  childIn = { id: first.id, name: [first.first_name, first.last_name].filter(Boolean).join(" ") };
  childOut = { id: sibling!.id, name: [sibling!.first_name, sibling!.last_name].filter(Boolean).join(" ") };

  const classes = (await call("GET", "/students/classes")) as { id: string; name: string }[];
  const sections = (await call("GET", "/students/sections")) as {
    id: string; name: string; class_id: string; class_teacher_id: string | null;
  }[];
  const cls = classes.find((c) => c.name === first.class_name)!;
  const section = sections.find((s) => s.class_id === cls.id && s.name === first.section_name)!;
  sectionId = section.id;
  expect(section.class_teacher_id, "the section has a class teacher").toBeTruthy();
  staffId = section.class_teacher_id!;
  staffUserPrior = lastLine(sql(`SELECT user_id FROM staff WHERE id = '${staffId}';`));

  const roles = (await call("GET", "/roles")) as { id: string; key: string }[];
  const teacherId = await makeUser(teacherUser, roles.find((r) => r.key === "teacher")!.id);
  await call("PATCH", `/students/staff/${staffId}`, { user_id: teacherId });

  const role = await call("POST", "/roles", {
    key: viewerRole, name: `QA announcements viewer ${RUN}`, permissions: ["announcements.view"],
  });
  await makeUser(viewerUser, role.id);
});

test.afterAll(async () => {
  cleanup();
  flag(false);
  flagOff();
  restoreModule();
  await api.dispose();
});

async function signIn(page: Page, username: string, password = PW) {
  await page.context().clearCookies();
  await page.goto(`/login?school=${S}`);
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/(home|parent|teacher|admin(\/(attendance|fees|students|staff|academics|settings|announcements|my-announcements))?)$/, { timeout: 30_000 });
}
const noSideScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), page.url()).toBe(true);
const titles = (page: { items: { title: string }[] }) => page.items.map((i) => i.title);

test("flag off: APIs 403, no links, announcement routes 404", async ({ page }) => {
  flag(false);
  flagOff();
  const principal = await token("principal", PW);
  const teacher = await token(teacherUser);
  const parent = await token("parent", PW);
  expect((await raw("GET", "/announcements", undefined, principal)).status()).toBe(403);
  expect((await raw("GET", "/announcements/mine", undefined, teacher)).status()).toBe(403);
  expect((await raw("GET", "/parent/announcements", undefined, parent)).status()).toBe(403);
  expect((await raw("GET", "/announcements", undefined, "")).status()).toBe(401);

  await signIn(page, "principal");
  await page.goto("/home");
  await expect(page.getByRole("link", { name: "Announcements" })).toHaveCount(0);
  await page.goto("/admin/announcements");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });

  await signIn(page, "parent");
  await page.goto("/parent");
  await expect(page.getByRole("link", { name: "Announcements" })).toHaveCount(0);
  await page.goto("/parent/announcements");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
});

test("pilot on: office posts school-wide, section and scheduled through the form", async ({ page }) => {
  flag(true);
  await signIn(page, "principal");
  await page.goto("/admin/announcements");
  await expect(page.getByRole("heading", { name: "Announcements", exact: true })).toBeVisible({ timeout: 30_000 });
  await noSideScroll(page);

  const post = async (title: string, setup: () => Promise<void>) => {
    await page.getByRole("link", { name: "New announcement" }).click();
    await expect(page).toHaveURL(/\/admin\/announcements\/new$/, { timeout: 30_000 });
    await page.getByLabel("Title").fill(title);
    await page.getByLabel("Message").fill("Dummy QA announcement body text.");
    await setup();
    await page.getByRole("button", { name: "Post announcement" }).click();
    await expect(page).toHaveURL(/\/admin\/announcements$/, { timeout: 30_000 });
    await expect(page.getByText(title, { exact: true })).toBeVisible({ timeout: 30_000 });
  };

  await post(SCHOOL_WIDE, async () => {
    await page.getByRole("radio", { name: /Whole school/ }).check();
  });
  await post(SECTION, async () => {
    await page.getByRole("radio", { name: /A section/ }).check();
    const classSelect = page.getByLabel("Class", { exact: true });
    const classValue = await classSelect.locator("option").nth(1).getAttribute("value");
    // Pick the class/section of the seeded parent's first child by value.
    const classes = (await call("GET", "/students/classes")) as { id: string; name: string }[];
    const sections = (await call("GET", "/students/sections")) as { id: string; class_id: string }[];
    const sec = sections.find((s) => s.id === sectionId)!;
    expect(classes.some((c) => c.id === sec.class_id)).toBe(true);
    expect(classValue).toBeTruthy();
    await classSelect.selectOption(sec.class_id);
    await page.getByLabel("Section", { exact: true }).selectOption(sectionId);
  });
  const later = new Date(Date.now() + 2 * 24 * 3600 * 1000);
  const local = new Date(later.getTime() + 5 * 3600 * 1000).toISOString().slice(0, 16); // Asia/Karachi wall time
  await post(SCHEDULED, async () => {
    await page.getByRole("radio", { name: /Whole school/ }).check();
    await page.getByText("Later", { exact: true }).click();
    await page.getByLabel("Date and time").fill(local);
  });
  await expect(page.getByText("Scheduled", { exact: true }).first()).toBeVisible();
  await noSideScroll(page);

  const principal = await token("principal", PW);
  const list = await call("GET", "/announcements?page_size=50", undefined, principal);
  for (const t of [SCHOOL_WIDE, SECTION, SCHEDULED]) expect(titles(list)).toContain(t);
  const byTitle = Object.fromEntries(list.items.map((i: { title: string }) => [i.title, i]));
  expect(byTitle[SCHOOL_WIDE].audience_type).toBe("all");
  expect(byTitle[SECTION].audience_type).toBe("section");
  expect(byTitle[SECTION].section_id).toBe(sectionId);
  expect(byTitle[SCHEDULED].is_published).toBe(false);
  madeIds.push(...[SCHOOL_WIDE, SECTION, SCHEDULED].map((t) => byTitle[t].id));
});

test("teacher inbox: school-wide + own section, scheduled hidden", async ({ page }) => {
  const teacher = await token(teacherUser);
  const mine = await call("GET", "/announcements/mine?page_size=50", undefined, teacher);
  expect(titles(mine)).toContain(SCHOOL_WIDE);
  expect(titles(mine)).toContain(SECTION);
  expect(titles(mine)).not.toContain(SCHEDULED);
  // A teacher has no office list (no announcements.view by default).
  expect((await raw("GET", "/announcements", undefined, teacher)).status()).toBe(403);

  await signIn(page, teacherUser, OWN);
  await page.goto("/teacher/announcements");
  await expect(page.getByText(SCHOOL_WIDE, { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(SECTION, { exact: true })).toBeVisible();
  await expect(page.getByText(SCHEDULED, { exact: true })).toHaveCount(0);
  await noSideScroll(page);
});

test("parent: home card + per-child list target by section, scheduled hidden", async ({ page }) => {
  const parent = await token("parent", PW);
  const inList = await call("GET", `/parent/children/${childIn!.id}/announcements?page_size=50`, undefined, parent);
  expect(titles(inList)).toContain(SCHOOL_WIDE);
  expect(titles(inList)).toContain(SECTION);
  expect(titles(inList)).not.toContain(SCHEDULED);
  const outList = await call("GET", `/parent/children/${childOut!.id}/announcements?page_size=50`, undefined, parent);
  expect(titles(outList)).toContain(SCHOOL_WIDE);
  expect(titles(outList)).not.toContain(SECTION);
  expect(titles(outList)).not.toContain(SCHEDULED);
  const union = await call("GET", "/parent/announcements?page_size=50", undefined, parent);
  expect(titles(union)).toContain(SECTION);
  expect(titles(union)).not.toContain(SCHEDULED);
  // Parents cannot read the office list or the staff inbox.
  expect((await raw("GET", "/announcements", undefined, parent)).status()).toBe(403);
  expect((await raw("GET", "/announcements/mine", undefined, parent)).status()).toBe(403);

  await signIn(page, "parent");
  await page.goto(`/parent?child=${childIn!.id}`);
  await expect(page.getByText(SCHOOL_WIDE, { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(SCHEDULED, { exact: true })).toHaveCount(0);
  await noSideScroll(page);
  await page.goto(`/parent/announcements?child=${childIn!.id}`);
  await expect(page.getByText(SECTION, { exact: true })).toBeVisible({ timeout: 30_000 });
  await page.goto(`/parent/announcements?child=${childOut!.id}`);
  await expect(page.getByText(SCHOOL_WIDE, { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(SECTION, { exact: true })).toHaveCount(0);
  await noSideScroll(page);
});

test("view-only login reads the office list but cannot post or edit", async ({ page }) => {
  const viewer = await token(viewerUser);
  const list = await call("GET", "/announcements?page_size=50", undefined, viewer);
  expect(titles(list)).toContain(SCHOOL_WIDE);
  const post = await raw("POST", "/announcements", { title: `QA viewer post ${RUN}`, body: "x", audience_type: "all" }, viewer);
  expect(post.status()).toBe(403);
  expect((await raw("DELETE", `/announcements/${madeIds[0]}`, undefined, viewer)).status()).toBe(403);

  await signIn(page, viewerUser, OWN);
  await page.goto("/admin/announcements");
  await expect(page.getByText(SCHOOL_WIDE, { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("link", { name: "New announcement" })).toHaveCount(0);
  await page.getByText(SCHOOL_WIDE, { exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/admin/announcements/${madeIds[0]}$`), { timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Save changes" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Delete announcement" })).toHaveCount(0);
  await noSideScroll(page);
});

test("flag off again: APIs 403, no links, routes 404", async ({ page }) => {
  flag(false);
  flagOff();
  const principal = await token("principal", PW);
  const parent = await token("parent", PW);
  expect((await raw("GET", "/announcements", undefined, principal)).status()).toBe(403);
  expect((await raw("GET", "/parent/announcements", undefined, parent)).status()).toBe(403);

  await signIn(page, "principal");
  await page.goto("/home");
  await expect(page.getByRole("link", { name: "Announcements" })).toHaveCount(0);
  await page.goto("/admin/announcements");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
});
