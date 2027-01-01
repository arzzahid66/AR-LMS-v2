import { execSync } from "node:child_process";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// Phase 2: daily diary (module diary + flag daily_diary, pilot al-noor) at
// 360px: flag off = APIs 403, no links, routes 404; pilot on = the class
// teacher writes today's homework for a free subject slot through the form
// (saving again edits the same entry), office writes an entry for the
// sibling's section, each parent child sees only their own section's entry
// (home card + diary page, no author id in the payload), a view-only login
// reads but cannot write; flag off hides everything again.
// Turns the flag/module on/off on al-noor, relinks one staff record to a temp
// teacher login and creates temp users/role/entries (all restored or deleted
// afterwards): throwaway database only.
// QA_PSQL = a psql command, as in 47-announcements-api.spec.ts.

const PW = "fss-dev-pass-2026";
const OWN = "Diary-own-pass-77!";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PSQL = process.env.QA_PSQL ?? "";
const S = "al-noor";
const RUN = Date.now().toString(36);
const teacherUser = `diary-t-${RUN}`;
const viewerUser = `diary-v-${RUN}`;
const viewerRole = `diary_view_${RUN}`;
const TEACHER_HW = `QA teacher homework ${RUN}`;
const TEACHER_HW2 = `QA teacher homework edited ${RUN}`;
const OFFICE_HW = `QA office homework ${RUN}`;
// School today in Asia/Karachi (UTC+5, no DST).
const TODAY = new Date(Date.now() + 5 * 3600 * 1000).toISOString().slice(0, 10);
const shift = (days: number) =>
  new Date(Date.parse(`${TODAY}T00:00:00Z`) + days * 24 * 3600 * 1000).toISOString().slice(0, 10);

test.skip(!PSQL, "needs a throwaway database (QA_PSQL set)");
test.describe.configure({ mode: "serial", timeout: 180_000 });

let api: APIRequestContext;
let admin = "";
let modulePrior: boolean | null = null; // null = no tenant_modules row before
let staffId = "";
let staffUserPrior = "";
let sectionIn = ""; // seeded parent's first child's section (has a class teacher)
let sectionOut = ""; // sibling's section
let subjectIn = { id: "", name: "" }; // a class subject with no entry today in sectionIn
let subjectOut = { id: "", name: "" };
let childIn: { id: string; name: string } | null = null;
let childOut: { id: string; name: string } | null = null;
let teacherEntryId = "";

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
      ? `UPDATE feature_flags SET stage = 'pilot' WHERE key = 'daily_diary' AND stage = 'off';` +
          `INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, 'daily_diary' ON CONFLICT DO NOTHING;` +
          `INSERT INTO tenant_modules (tenant_id, module_key, enabled) SELECT current_setting('app.tenant_id')::uuid, 'diary', true ON CONFLICT (tenant_id, module_key) DO UPDATE SET enabled = true;`
      : `DELETE FROM feature_flag_tenants WHERE flag_key = 'daily_diary' AND tenant_id = current_setting('app.tenant_id')::uuid;`,
  );
const flagOff = () =>
  sql(`UPDATE feature_flags SET stage = 'off' WHERE key = 'daily_diary' AND NOT EXISTS (SELECT 1 FROM feature_flag_tenants WHERE flag_key = 'daily_diary');`);
const restoreModule = () => {
  if (modulePrior === null)
    sql(`DELETE FROM tenant_modules WHERE module_key = 'diary' AND tenant_id = current_setting('app.tenant_id')::uuid;`);
  else
    sql(`UPDATE tenant_modules SET enabled = ${modulePrior} WHERE module_key = 'diary' AND tenant_id = current_setting('app.tenant_id')::uuid;`);
};
const cleanup = () => {
  if (staffId)
    sql(`UPDATE staff SET user_id = ${staffUserPrior ? `'${staffUserPrior}'` : "NULL"} WHERE id = '${staffId}';`);
  sql(
    `DELETE FROM diary_entries WHERE tenant_id = current_setting('app.tenant_id')::uuid AND homework LIKE '%${RUN}%';` +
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
  const prior = lastLine(sql(`SELECT enabled FROM tenant_modules WHERE module_key = 'diary';`));
  modulePrior = prior === "" ? null : prior === "t" || prior === "true";
  cleanup();

  // The seeded parent's children decide the sections under test: one child in
  // a section with a class teacher, a sibling outside it (seed shape checked).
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

  const classes = (await call("GET", "/students/classes")) as { id: string; name: string; subject_ids: string[] }[];
  const sections = (await call("GET", "/students/sections")) as {
    id: string; name: string; class_id: string; class_teacher_id: string | null;
  }[];
  const subjects = (await call("GET", "/students/subjects")) as { id: string; name: string }[];
  const findSection = (child: { class_name: string | null; section_name: string | null }) => {
    const cls = classes.find((c) => c.name === child.class_name)!;
    return { cls, section: sections.find((s) => s.class_id === cls.id && s.name === child.section_name)! };
  };
  const inSide = findSection(first);
  const outSide = findSection(sibling!);
  sectionIn = inSide.section.id;
  sectionOut = outSide.section.id;
  expect(inSide.section.class_teacher_id, "the first child's section has a class teacher").toBeTruthy();
  staffId = inSide.section.class_teacher_id!;
  staffUserPrior = lastLine(sql(`SELECT user_id FROM staff WHERE id = '${staffId}';`));

  // A subject taught in the class with no entry today, so the QA upsert never
  // overwrites a demo entry (and cleanup only deletes its own rows).
  const freeSubject = (cls: { subject_ids: string[] }, sectionId: string) => {
    const used = sql(
      `SELECT subject_id FROM diary_entries WHERE section_id = '${sectionId}' AND entry_date = '${TODAY}';`,
    );
    const free = cls.subject_ids.find((id) => !used.includes(id));
    expect(free, "a class subject is free today").toBeTruthy();
    return subjects.find((s) => s.id === free)!;
  };
  subjectIn = freeSubject(inSide.cls, sectionIn);
  subjectOut = freeSubject(outSide.cls, sectionOut);

  const roles = (await call("GET", "/roles")) as { id: string; key: string }[];
  const teacherId = await makeUser(teacherUser, roles.find((r) => r.key === "teacher")!.id);
  await call("PATCH", `/students/staff/${staffId}`, { user_id: teacherId });

  const role = await call("POST", "/roles", {
    key: viewerRole, name: `QA diary viewer ${RUN}`, permissions: ["diary.view"],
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
const homework = (page: { items: { homework: string }[] }) => page.items.map((i) => i.homework);

test("flag off: APIs 403, no links, diary routes 404", async ({ page }) => {
  flag(false);
  flagOff();
  const principal = await token("principal", PW);
  const teacher = await token(teacherUser);
  const parent = await token("parent", PW);
  expect((await raw("GET", "/diary", undefined, principal)).status()).toBe(403);
  expect((await raw("GET", "/diary", undefined, teacher)).status()).toBe(403);
  expect((await raw("GET", `/parent/children/${childIn!.id}/diary`, undefined, parent)).status()).toBe(403);
  expect((await raw("GET", "/diary", undefined, "")).status()).toBe(401);

  await signIn(page, "principal");
  await page.goto("/home");
  await expect(page.getByRole("link", { name: "Daily diary" })).toHaveCount(0);
  await page.goto("/admin/diary");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });

  await signIn(page, teacherUser, OWN);
  await page.goto("/teacher/diary");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });

  await signIn(page, "parent");
  await page.goto("/parent");
  await expect(page.getByRole("link", { name: "Daily diary" })).toHaveCount(0);
  await page.goto("/parent/diary");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
});

test("pilot on: class teacher writes today's homework, saving again edits the same entry", async ({ page }) => {
  flag(true);
  await signIn(page, teacherUser, OWN);
  await page.goto("/teacher/diary");
  await expect(page.getByRole("heading", { name: "Daily diary", exact: true })).toBeVisible({ timeout: 30_000 });
  await noSideScroll(page);

  const slot = page.getByTestId("diary-slot").filter({ hasText: subjectIn.name }).first();
  await expect(slot).toBeVisible({ timeout: 30_000 });
  await slot.getByLabel("Homework", { exact: true }).fill(TEACHER_HW);
  await slot.getByRole("button", { name: "Save entry" }).click();
  await expect(slot.getByText("Saved.", { exact: true })).toBeVisible({ timeout: 30_000 });

  const teacher = await token(teacherUser);
  const list = await call("GET", `/diary?section_id=${sectionIn}&date_from=${TODAY}&date_to=${TODAY}&page_size=50`, undefined, teacher);
  const mine = list.items.filter((i: { homework: string }) => i.homework === TEACHER_HW);
  expect(mine).toHaveLength(1);
  teacherEntryId = mine[0].id;
  expect(mine[0].subject_id).toBe(subjectIn.id);
  expect(mine[0].editable).toBe(true);

  // Saving again from the reloaded slot edits the same row (upsert).
  await page.goto("/teacher/diary");
  const slot2 = page.getByTestId("diary-slot").filter({ hasText: subjectIn.name }).first();
  await expect(slot2.getByLabel("Homework", { exact: true })).toHaveValue(TEACHER_HW, { timeout: 30_000 });
  await slot2.getByLabel("Homework", { exact: true }).fill(TEACHER_HW2);
  await slot2.getByRole("button", { name: "Save changes" }).click();
  await expect(slot2.getByText("Saved.", { exact: true })).toBeVisible({ timeout: 30_000 });
  const after = await call("GET", `/diary/${teacherEntryId}`, undefined, teacher);
  expect(after.homework).toBe(TEACHER_HW2);

  // Out of scope and out of window, straight at the API.
  const other = await raw("PUT", "/diary", {
    section_id: sectionOut, subject_id: subjectOut.id, entry_date: TODAY, homework: `QA out of scope ${RUN}`, expected: null,
  }, teacher);
  expect(other.status()).toBe(404);
  const future = await raw("PUT", "/diary", {
    section_id: sectionIn, subject_id: subjectIn.id, entry_date: shift(1), homework: `QA future ${RUN}`, expected: null,
  }, teacher);
  expect(future.status()).toBe(422);
  const locked = await raw("PUT", "/diary", {
    section_id: sectionIn, subject_id: subjectIn.id, entry_date: shift(-3), homework: `QA locked ${RUN}`, expected: null,
  }, teacher);
  expect(locked.status()).toBe(409);
  await noSideScroll(page);
});

test("office: sees the teacher entry and writes one for the sibling's section", async ({ page }) => {
  await signIn(page, "principal");
  await page.goto("/admin/diary");
  await expect(page.getByRole("heading", { name: "Daily diary", exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("diary-entry").filter({ hasText: TEACHER_HW2 })).toBeVisible({ timeout: 30_000 });
  await noSideScroll(page);

  await page.getByText("Write an entry", { exact: true }).click();
  const form = page.locator("form").filter({ has: page.getByLabel("Section", { exact: true }) }).last();
  await form.getByLabel("Section", { exact: true }).selectOption(sectionOut);
  await form.getByLabel("Subject", { exact: true }).selectOption(subjectOut.id);
  await form.getByLabel("Homework", { exact: true }).fill(OFFICE_HW);
  await form.getByRole("button", { name: "Save entry" }).click();
  await expect(form.getByText("Saved.", { exact: true })).toBeVisible({ timeout: 30_000 });

  await page.goto(`/admin/diary?section=${sectionOut}&date=${TODAY}`);
  await expect(page.getByTestId("diary-entry").filter({ hasText: OFFICE_HW })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("diary-entry").filter({ hasText: TEACHER_HW2 })).toHaveCount(0);
  await noSideScroll(page);

  const principal = await token("principal", PW);
  const list = await call("GET", `/diary?date_from=${TODAY}&date_to=${TODAY}&page_size=50`, undefined, principal);
  expect(homework(list)).toContain(TEACHER_HW2);
  expect(homework(list)).toContain(OFFICE_HW);
});

test("parent: each child sees only their own section's entry", async ({ page }) => {
  const parent = await token("parent", PW);
  const inList = await call("GET", `/parent/children/${childIn!.id}/diary?page_size=50`, undefined, parent);
  expect(homework(inList)).toContain(TEACHER_HW2);
  expect(homework(inList)).not.toContain(OFFICE_HW);
  const qaItem = inList.items.find((i: { homework: string }) => i.homework === TEACHER_HW2);
  expect(qaItem).not.toHaveProperty("author_staff_id");
  const outList = await call("GET", `/parent/children/${childOut!.id}/diary?page_size=50`, undefined, parent);
  expect(homework(outList)).toContain(OFFICE_HW);
  expect(homework(outList)).not.toContain(TEACHER_HW2);
  // Parents cannot read the office list or write.
  expect((await raw("GET", "/diary", undefined, parent)).status()).toBe(403);
  expect((await raw("PUT", "/diary", {
    section_id: sectionIn, subject_id: subjectIn.id, entry_date: TODAY, homework: `QA parent write ${RUN}`, expected: null,
  }, parent)).status()).toBe(403);

  await signIn(page, "parent");
  await page.goto(`/parent?child=${childIn!.id}`);
  await expect(page.getByTestId("diary-card")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(TEACHER_HW2, { exact: true })).toBeVisible();
  await noSideScroll(page);
  await page.goto(`/parent/diary?child=${childIn!.id}`);
  await expect(page.getByText(TEACHER_HW2, { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(OFFICE_HW, { exact: true })).toHaveCount(0);
  await page.goto(`/parent/diary?child=${childOut!.id}`);
  await expect(page.getByTestId("diary-entry").filter({ hasText: OFFICE_HW })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("diary-entry").filter({ hasText: TEACHER_HW2 })).toHaveCount(0);
  await noSideScroll(page);
});

test("view-only login reads the office list but cannot write", async ({ page }) => {
  const viewer = await token(viewerUser);
  const list = await call("GET", `/diary?date_from=${TODAY}&date_to=${TODAY}&page_size=50`, undefined, viewer);
  expect(homework(list)).toContain(TEACHER_HW2);
  expect((await raw("PUT", "/diary", {
    section_id: sectionIn, subject_id: subjectIn.id, entry_date: TODAY, homework: `QA viewer write ${RUN}`, expected: null,
  }, viewer)).status()).toBe(403);

  await signIn(page, viewerUser, OWN);
  await page.goto("/admin/diary");
  await expect(page.getByTestId("diary-entry").filter({ hasText: TEACHER_HW2 })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Write an entry", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Edit entry", { exact: true })).toHaveCount(0);
  await noSideScroll(page);
});

test("flag off again: APIs 403, no links, routes 404", async ({ page }) => {
  flag(false);
  flagOff();
  const principal = await token("principal", PW);
  const parent = await token("parent", PW);
  expect((await raw("GET", "/diary", undefined, principal)).status()).toBe(403);
  expect((await raw("GET", `/parent/children/${childIn!.id}/diary`, undefined, parent)).status()).toBe(403);

  await signIn(page, "principal");
  await page.goto("/home");
  await expect(page.getByRole("link", { name: "Daily diary" })).toHaveCount(0);
  await page.goto("/admin/diary");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
});
