import { execSync } from "node:child_process";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// Phase 2: timetable (module timetable + flag timetable, pilot al-noor) at
// 360px: flag off = APIs 403, no links, routes 404; pilot on = office builds
// today's lesson + a Sunday break through the form, edits and deletes, and
// section/teacher/period-number clashes are refused in plain words with the
// form keeping what was typed; the teacher sees today + week, each parent
// child sees only their own section (home card + week, no staff id), a
// view-only login reads but cannot write, print is one A4-landscape page,
// and the 7-tab parent bottom bar (announcements + diary + timetable +
// parent_pwa on) keeps every label whole; flag off hides everything again.
// Turns flags/modules on/off on al-noor, relinks one staff record to a temp
// teacher login and creates temp users/role/entries (all restored or deleted
// afterwards): throwaway database only.
// QA_PSQL = a psql command, as in 47-announcements-api.spec.ts.

const PW = "fss-dev-pass-2026";
const OWN = "Timetable-own-pass-77!";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PSQL = process.env.QA_PSQL ?? "";
const S = "al-noor";
const RUN = Date.now().toString(36);
const teacherUser = `tt-t-${RUN}`;
const viewerUser = `tt-v-${RUN}`;
const viewerRole = `tt_view_${RUN}`;
const ROOM_IN = `QA-TT-${RUN}`;
const ROOM_IN_EDITED = `QA-TT-${RUN}-E`;
const ROOM_OUT = `QA-TT-${RUN}-O`;
const ROOM_CLASH = `QA-TT-${RUN}-C`;
const BREAK_LABEL = `QA-TT break ${RUN}`;
// School today in Asia/Karachi (UTC+5, no DST); weekday 1 = Monday .. 7 = Sunday.
const TODAY = new Date(Date.now() + 5 * 3600 * 1000);
const WEEKDAY = ((TODAY.getUTCDay() + 6) % 7) + 1;
const DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

test.skip(!PSQL, "needs a throwaway database (QA_PSQL set)");
test.describe.configure({ mode: "serial", timeout: 180_000 });

let api: APIRequestContext;
let admin = "";
const modulePrior = new Map<string, boolean | null>(); // null = no tenant_modules row before
const flagPrior = new Map<string, { stage: string; pilot: boolean }>();
let staffId = ""; // class teacher of the first child's section (the QA teacher)
let staffName = "";
let staffOtherId = ""; // another active teacher of the same branch
let staffUserPrior = "";
let sectionIn = ""; // seeded parent's first child's section
let sectionOut = ""; // sibling's section
let subjectIn = { id: "", name: "" };
let subjectOut = { id: "", name: "" };
let childIn: { id: string; name: string } | null = null;
let childOut: { id: string; name: string } | null = null;
let entryInId = "";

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

// Pilot toggles, restored exactly afterwards (module rows and flag stage/pilot).
const MODULES = ["timetable", "diary", "announcements"];
const FLAGS: Record<string, string | null> = {
  timetable: "timetable",
  daily_diary: "diary",
  announcements: "announcements",
  parent_pwa: null, // flag only, no module
};
function setPilot(flagKey: string, on: boolean) {
  const moduleKey = FLAGS[flagKey];
  if (on) {
    sql(
      `UPDATE feature_flags SET stage = 'pilot' WHERE key = '${flagKey}' AND stage = 'off';` +
        `INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, '${flagKey}' ON CONFLICT DO NOTHING;` +
        (moduleKey
          ? `INSERT INTO tenant_modules (tenant_id, module_key, enabled) SELECT current_setting('app.tenant_id')::uuid, '${moduleKey}', true ON CONFLICT (tenant_id, module_key) DO UPDATE SET enabled = true;`
          : ""),
    );
  } else {
    sql(`DELETE FROM feature_flag_tenants WHERE flag_key = '${flagKey}' AND tenant_id = current_setting('app.tenant_id')::uuid;`);
    restoreFlag(flagKey);
    if (moduleKey) restoreModule(moduleKey);
  }
}
function restoreFlag(flagKey: string) {
  const prior = flagPrior.get(flagKey);
  if (!prior) return;
  if (prior.pilot)
    sql(`INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, '${flagKey}' ON CONFLICT DO NOTHING;`);
  sql(
    `UPDATE feature_flags SET stage = '${prior.stage}' WHERE key = '${flagKey}'` +
      (prior.stage === "off" ? ` AND NOT EXISTS (SELECT 1 FROM feature_flag_tenants WHERE flag_key = '${flagKey}')` : "") +
      `;`,
  );
}
function restoreModule(moduleKey: string) {
  const prior = modulePrior.get(moduleKey);
  if (prior === undefined) return;
  if (prior === null)
    sql(`DELETE FROM tenant_modules WHERE module_key = '${moduleKey}' AND tenant_id = current_setting('app.tenant_id')::uuid;`);
  else
    sql(`UPDATE tenant_modules SET enabled = ${prior} WHERE module_key = '${moduleKey}' AND tenant_id = current_setting('app.tenant_id')::uuid;`);
}
const cleanup = () => {
  if (staffId)
    sql(`UPDATE staff SET user_id = ${staffUserPrior ? `'${staffUserPrior}'` : "NULL"} WHERE id = '${staffId}';`);
  sql(
    `DELETE FROM timetable_entries WHERE tenant_id = current_setting('app.tenant_id')::uuid AND (room LIKE 'QA-TT-%' OR label LIKE 'QA-TT%');` +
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
  for (const m of MODULES) {
    const prior = lastLine(sql(`SELECT enabled FROM tenant_modules WHERE module_key = '${m}';`));
    modulePrior.set(m, prior === "" ? null : prior === "t" || prior === "true");
  }
  for (const f of Object.keys(FLAGS)) {
    const stage = lastLine(sql(`SELECT stage FROM feature_flags WHERE key = '${f}';`));
    const pilot = lastLine(
      sql(`SELECT count(*) FROM feature_flag_tenants WHERE flag_key = '${f}' AND tenant_id = current_setting('app.tenant_id')::uuid;`),
    );
    flagPrior.set(f, { stage, pilot: pilot !== "0" && pilot !== "" });
    setPilot(f, false); // start from off, whatever a previous run left
  }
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

  const classes = (await call("GET", "/students/classes")) as {
    id: string; name: string; branch_id: string; subject_ids: string[];
  }[];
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
  staffName = lastLine(sql(`SELECT name FROM staff WHERE id = '${staffId}';`));
  staffOtherId = lastLine(
    sql(
      `SELECT id FROM staff WHERE status = 'active' AND branch_id = '${inSide.cls.branch_id}' AND id <> '${staffId}' ORDER BY name LIMIT 1;`,
    ),
  );
  expect(staffOtherId, "another active teacher in the branch").toBeTruthy();
  subjectIn = subjects.find((s) => s.id === inSide.cls.subject_ids[0])!;
  subjectOut = subjects.find((s) => s.id === outSide.cls.subject_ids[0])!;
  expect(subjectIn && subjectOut, "both classes teach a subject").toBeTruthy();

  const roles = (await call("GET", "/roles")) as { id: string; key: string }[];
  const teacherId = await makeUser(teacherUser, roles.find((r) => r.key === "teacher")!.id);
  await call("PATCH", `/students/staff/${staffId}`, { user_id: teacherId });

  // View-only: reads the office grid (academics.view for the pickers) and the
  // print sheet, but holds no timetable.manage.
  const role = await call("POST", "/roles", {
    key: viewerRole, name: `QA timetable viewer ${RUN}`,
    permissions: ["timetable.view", "academics.view"],
  });
  await makeUser(viewerUser, role.id);
});

test.afterAll(async () => {
  cleanup();
  for (const f of Object.keys(FLAGS)) setPilot(f, false);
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
const rooms = (entries: { room: string | null }[]) => entries.map((e) => e.room);

/** Fill the office add/edit panel (the form with a Period number field). */
async function fillPeriod(
  page: Page,
  opts: { subject?: string; teacher?: string; weekday: number; period: number; start: string; end: string; room: string },
) {
  const form = page.locator("form").filter({ has: page.getByLabel("Period number", { exact: true }) }).last();
  if (opts.subject) await form.getByLabel("Subject", { exact: true }).selectOption(opts.subject);
  if (opts.teacher) await form.getByLabel("Teacher", { exact: true }).selectOption(opts.teacher);
  await form.getByLabel("Day", { exact: true }).selectOption(String(opts.weekday));
  await form.getByLabel("Period number", { exact: true }).fill(String(opts.period));
  await form.getByLabel("Starts", { exact: true }).fill(opts.start);
  await form.getByLabel("Ends", { exact: true }).fill(opts.end);
  await form.getByLabel("Room (optional)", { exact: true }).fill(opts.room);
  return form;
}

test("flag off: APIs 403, no links, timetable routes 404", async ({ page }) => {
  setPilot("timetable", false);
  const principal = await token("principal", PW);
  const teacher = await token(teacherUser);
  const parent = await token("parent", PW);
  expect((await raw("GET", "/timetable", undefined, principal)).status()).toBe(403);
  expect((await raw("GET", "/timetable/me", undefined, teacher)).status()).toBe(403);
  expect((await raw("GET", `/parent/children/${childIn!.id}/timetable`, undefined, parent)).status()).toBe(403);
  expect((await raw("GET", "/timetable", undefined, "")).status()).toBe(401);

  await signIn(page, "principal");
  await page.goto("/home");
  await expect(page.getByRole("link", { name: "Timetable" })).toHaveCount(0);
  await page.goto("/admin/timetable");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
  await page.goto(`/admin/timetable/print?section=${sectionIn}`);
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });

  await signIn(page, teacherUser, OWN);
  await page.goto("/teacher/timetable");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });

  await signIn(page, "parent");
  await page.goto("/parent");
  await expect(page.getByRole("link", { name: "Timetable" })).toHaveCount(0);
  await page.goto("/parent/timetable");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
});

test("office builds today's lesson and a Sunday break, edits, deletes the break", async ({ page }) => {
  setPilot("timetable", true);
  await signIn(page, "principal");
  await page.goto(`/admin/timetable?section=${sectionIn}&day=${WEEKDAY}`);
  await expect(page.getByRole("heading", { name: "Timetable", exact: true })).toBeVisible({ timeout: 30_000 });
  await noSideScroll(page);

  // Build today's lesson through the Add period panel (late slot, clear of
  // the seeded school day).
  await page.getByRole("link", { name: "Add period", exact: true }).click();
  const form = await fillPeriod(page, {
    subject: subjectIn.id, teacher: staffId, weekday: WEEKDAY, period: 9,
    start: "18:00", end: "18:40", room: ROOM_IN,
  });
  await form.getByRole("button", { name: "Save period" }).click();
  await expect(form.getByText("Saved.", { exact: true })).toBeVisible({ timeout: 30_000 });

  const principal = await token("principal", PW);
  const week = await call("GET", `/timetable/section/${sectionIn}`, undefined, principal);
  const mine = week.entries.filter((e: { room: string | null }) => e.room === ROOM_IN);
  expect(mine).toHaveLength(1);
  entryInId = mine[0].id;
  expect(mine[0].weekday).toBe(WEEKDAY);
  expect(mine[0].period_no).toBe(9);
  expect(mine[0].subject_id).toBe(subjectIn.id);
  expect(mine[0].staff_id).toBe(staffId);

  await page.goto(`/admin/timetable?section=${sectionIn}&day=${WEEKDAY}`);
  await expect(page.getByTestId("timetable-entry").filter({ hasText: ROOM_IN })).toBeVisible({ timeout: 30_000 });
  await noSideScroll(page);

  // A Sunday break (no subject/teacher): seven day chips, 4+3, each ≥44px.
  await page.goto(`/admin/timetable?section=${sectionIn}&day=7&add=7-18`);
  const breakForm = page.locator("form").filter({ has: page.getByLabel("Period number", { exact: true }) }).last();
  await breakForm.getByLabel(/Break/).check();
  await breakForm.getByLabel("Break name (optional)", { exact: true }).fill(BREAK_LABEL);
  await breakForm.getByLabel("Starts", { exact: true }).fill("17:10");
  await breakForm.getByLabel("Ends", { exact: true }).fill("17:30");
  await breakForm.getByRole("button", { name: "Save period" }).click();
  await expect(breakForm.getByText("Saved.", { exact: true })).toBeVisible({ timeout: 30_000 });

  await page.goto(`/admin/timetable?section=${sectionIn}&day=7`);
  await expect(page.getByTestId("timetable-entry").filter({ hasText: BREAK_LABEL })).toBeVisible({ timeout: 30_000 });
  const chips = page.getByRole("navigation", { name: "Day" }).getByRole("link");
  await expect(chips).toHaveCount(7);
  for (const chip of await chips.all()) {
    const box = await chip.boundingBox();
    expect(box && box.width >= 44 && box.height >= 44, "day chip ≥44px").toBe(true);
  }
  await expect(page.getByRole("link", { name: /^Sunday/ })).toBeVisible();
  await noSideScroll(page);

  // Edit the lesson's room through its Edit panel; same entry id.
  await page.goto(`/admin/timetable?section=${sectionIn}&day=${WEEKDAY}`);
  await page.getByRole("link", { name: `Edit period 9 on ${DAY_NAMES[WEEKDAY - 1]}` }).first().click();
  const editForm = page.locator("form").filter({ has: page.getByLabel("Period number", { exact: true }) }).last();
  await expect(editForm.getByLabel("Room (optional)", { exact: true })).toHaveValue(ROOM_IN, { timeout: 30_000 });
  await editForm.getByLabel("Room (optional)", { exact: true }).fill(ROOM_IN_EDITED);
  await editForm.getByRole("button", { name: "Save changes" }).click();
  await expect(editForm.getByText("Saved.", { exact: true })).toBeVisible({ timeout: 30_000 });
  const after = await call("GET", `/timetable/${entryInId}`, undefined, principal);
  expect(after.room).toBe(ROOM_IN_EDITED);

  // Delete the break: two taps (arm, then confirm), then it is gone.
  const week2 = await call("GET", `/timetable/section/${sectionIn}`, undefined, principal);
  const breakEntry = week2.entries.find((e: { label: string | null }) => e.label === BREAK_LABEL);
  expect(breakEntry, "break entry saved").toBeTruthy();
  await page.goto(`/admin/timetable?section=${sectionIn}&day=7&edit=${breakEntry.id}`);
  await page.getByRole("button", { name: "Delete period" }).click();
  await page.getByRole("button", { name: "Tap again to confirm" }).click();
  // The edit panel closes with the entry gone from the day list.
  await expect(page.getByRole("button", { name: "Delete period" })).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByTestId("timetable-entry").filter({ hasText: BREAK_LABEL })).toHaveCount(0);
  const week3 = await call("GET", `/timetable/section/${sectionIn}`, undefined, principal);
  expect(week3.entries.some((e: { label: string | null }) => e.label === BREAK_LABEL)).toBe(false);
  await noSideScroll(page);
});

test("clashes refused in plain words: section, teacher, period number", async ({ page }) => {
  await signIn(page, "principal");
  const principal = await token("principal", PW);
  const before = (await call("GET", "/timetable", undefined, principal)) as { room: string | null }[];

  const attempt = async (
    section: string,
    opts: { subject: string; teacher: string; period: number; start: string; end: string },
    alert: string,
  ) => {
    await page.goto(`/admin/timetable?section=${section}&day=${WEEKDAY}&add=${WEEKDAY}-${opts.period}`);
    const form = await fillPeriod(page, { ...opts, weekday: WEEKDAY, room: ROOM_CLASH });
    await form.getByRole("button", { name: "Save period" }).click();
    await expect(form.getByText(alert, { exact: false })).toBeVisible({ timeout: 30_000 });
    // What was typed stays in the form; nothing was saved.
    await expect(form.getByLabel("Room (optional)", { exact: true })).toHaveValue(ROOM_CLASH);
    await noSideScroll(page);
  };

  // Same section, overlapping time, another teacher → section clash.
  await attempt(sectionIn, {
    subject: subjectIn.id, teacher: staffOtherId, period: 18, start: "18:10", end: "18:50",
  }, "Clash: this section already has a period at that time.");
  // Sibling section, overlapping time, same teacher → teacher clash.
  await attempt(sectionOut, {
    subject: subjectOut.id, teacher: staffId, period: 18, start: "18:10", end: "18:50",
  }, "Clash: this teacher already has a period at that time.");
  // Same section and period number, free time, another teacher → period clash.
  await attempt(sectionIn, {
    subject: subjectIn.id, teacher: staffOtherId, period: 9, start: "20:00", end: "20:40",
  }, "Clash: this section already has that period number that day.");

  const after = (await call("GET", "/timetable", undefined, principal)) as { room: string | null }[];
  expect(after).toHaveLength(before.length);
  expect(rooms(after)).not.toContain(ROOM_CLASH);
  // The API says 409 for the same teacher clash, straight at the API.
  const clash = await raw("POST", "/timetable", {
    section_id: sectionOut, subject_id: subjectOut.id, staff_id: staffId,
    weekday: WEEKDAY, period_no: 18, start_time: "18:10", end_time: "18:50",
    room: ROOM_CLASH, is_break: false, label: null,
  }, principal);
  expect(clash.status()).toBe(409);

  // The sibling section's own lesson today (another teacher, next slot):
  // built at the API, read back by parent/teacher tests below.
  const sibling = await call("POST", "/timetable", {
    section_id: sectionOut, subject_id: subjectOut.id, staff_id: staffOtherId,
    weekday: WEEKDAY, period_no: 20, start_time: "18:45", end_time: "19:25",
    room: ROOM_OUT, is_break: false, label: null,
  }, principal);
  expect(sibling.room).toBe(ROOM_OUT);
});

test("teacher sees today and the week, cannot write", async ({ page }) => {
  const teacher = await token(teacherUser);
  const me = (await call("GET", "/timetable/me", undefined, teacher)) as { room: string | null; staff_id: string }[];
  expect(rooms(me)).toContain(ROOM_IN_EDITED);
  expect(rooms(me)).not.toContain(ROOM_OUT);
  expect(me.every((e) => e.staff_id === staffId)).toBe(true);
  const today = await call("GET", "/timetable/me/today", undefined, teacher);
  expect(today.weekday).toBe(WEEKDAY);
  expect(rooms(today.entries)).toContain(ROOM_IN_EDITED);
  expect((await raw("POST", "/timetable", {
    section_id: sectionIn, subject_id: subjectIn.id, staff_id: staffId,
    weekday: WEEKDAY, period_no: 17, start_time: "16:00", end_time: "16:40",
    room: ROOM_CLASH, is_break: false, label: null,
  }, teacher)).status()).toBe(403);

  await signIn(page, teacherUser, OWN);
  await page.goto("/teacher/timetable");
  await expect(page.getByRole("heading", { name: "My timetable", exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("timetable-entry").filter({ hasText: ROOM_IN_EDITED }).first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(ROOM_OUT, { exact: false })).toHaveCount(0);
  await noSideScroll(page);
});

test("parent: each child sees only their own section's week", async ({ page }) => {
  const parent = await token("parent", PW);
  const inWeek = await call("GET", `/parent/children/${childIn!.id}/timetable`, undefined, parent);
  expect(rooms(inWeek.entries)).toContain(ROOM_IN_EDITED);
  expect(rooms(inWeek.entries)).not.toContain(ROOM_OUT);
  const qaItem = inWeek.entries.find((e: { room: string | null }) => e.room === ROOM_IN_EDITED);
  expect(qaItem.teacher_name).toBe(staffName);
  expect(qaItem).not.toHaveProperty("staff_id");
  const outWeek = await call("GET", `/parent/children/${childOut!.id}/timetable`, undefined, parent);
  expect(rooms(outWeek.entries)).toContain(ROOM_OUT);
  expect(rooms(outWeek.entries)).not.toContain(ROOM_IN_EDITED);
  // Parents cannot read the office list or write.
  expect((await raw("GET", "/timetable", undefined, parent)).status()).toBe(403);
  expect((await raw("POST", "/timetable", {
    section_id: sectionIn, subject_id: subjectIn.id, staff_id: staffId,
    weekday: WEEKDAY, period_no: 17, start_time: "16:00", end_time: "16:40",
    room: ROOM_CLASH, is_break: false, label: null,
  }, parent)).status()).toBe(403);

  await signIn(page, "parent");
  await page.goto(`/parent?child=${childIn!.id}`);
  await expect(page.getByTestId("timetable-card")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("timetable-card").getByText(ROOM_IN_EDITED, { exact: false })).toBeVisible();
  await noSideScroll(page);
  await page.goto(`/parent/timetable?child=${childIn!.id}`);
  await expect(page.getByTestId("timetable-entry").filter({ hasText: ROOM_IN_EDITED })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(ROOM_OUT, { exact: false })).toHaveCount(0);
  await page.goto(`/parent/timetable?child=${childOut!.id}`);
  await expect(page.getByTestId("timetable-entry").filter({ hasText: ROOM_OUT })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(ROOM_IN_EDITED, { exact: false })).toHaveCount(0);
  await noSideScroll(page);
});

test("view-only login reads office + print, cannot write; print is one A4 page", async ({ page }) => {
  const viewer = await token(viewerUser);
  const list = (await call("GET", "/timetable", undefined, viewer)) as { room: string | null }[];
  expect(rooms(list)).toContain(ROOM_IN_EDITED);
  expect((await raw("POST", "/timetable", {
    section_id: sectionIn, subject_id: subjectIn.id, staff_id: staffId,
    weekday: WEEKDAY, period_no: 17, start_time: "16:00", end_time: "16:40",
    room: ROOM_CLASH, is_break: false, label: null,
  }, viewer)).status()).toBe(403);
  expect((await raw("DELETE", `/timetable/${entryInId}`, undefined, viewer)).status()).toBe(403);

  await signIn(page, viewerUser, OWN);
  await page.goto(`/admin/timetable?section=${sectionIn}&day=${WEEKDAY}`);
  await expect(page.getByText("You can read the timetable here.", { exact: false })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("timetable-entry").filter({ hasText: ROOM_IN_EDITED })).toBeVisible();
  await expect(page.getByRole("link", { name: "Add period", exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: /^Edit period/ })).toHaveCount(0);
  await noSideScroll(page);

  // Print sheet: school + section + the lesson, page itself never side-scrolls
  // at 360px (the sheet scrolls inside its wrapper), one A4-landscape page.
  await signIn(page, "principal");
  await page.goto(`/admin/timetable/print?section=${sectionIn}`);
  const sheet = page.getByRole("article", { name: "Weekly timetable" });
  await expect(sheet).toBeVisible({ timeout: 30_000 });
  await expect(sheet.getByText(ROOM_IN_EDITED, { exact: false })).toBeVisible();
  await expect(sheet.getByText(subjectIn.name, { exact: false }).first()).toBeVisible();
  await noSideScroll(page);
  await page.emulateMedia({ media: "print" });
  const pdf = await page.pdf({ format: "A4", landscape: true, printBackground: true });
  const pages = pdf.toString("latin1").match(/\/Type\s*\/Page[^s]/g) ?? [];
  expect(pages.length, "print PDF page count").toBe(1);
  await page.emulateMedia({ media: "screen" });
});

test("mobile: 7-tab parent bottom bar keeps every label whole at 360px", async ({ page }) => {
  setPilot("announcements", true);
  setPilot("daily_diary", true);
  setPilot("parent_pwa", true);
  try {
    await signIn(page, "parent");
    await page.goto(`/parent?child=${childIn!.id}`);
    const nav = page.getByTestId("parent-bottom-nav");
    await expect(nav).toBeVisible({ timeout: 30_000 });
    const links = nav.getByRole("link");
    await expect(links).toHaveCount(7);
    for (const label of ["Home", "Attendance", "Fees", "Announcements", "Daily diary", "Timetable", "More"])
      await expect(nav.getByRole("link", { name: label, exact: true })).toBeVisible();
    // Short labels whole (not truncated), tabs ≥44px tall, no side scroll.
    const measured = await nav.evaluate((el) =>
      [...el.querySelectorAll("a")].map((a) => {
        const span = a.querySelector("span:last-child") as HTMLElement;
        const box = a.getBoundingClientRect();
        return {
          text: span.textContent?.trim(),
          whole: span.scrollWidth <= span.clientWidth,
          width: box.width,
          height: box.height,
        };
      }),
    );
    expect(measured.map((m) => m.text)).toEqual(["Home", "Present", "Fees", "Notices", "Diary", "Timetable", "More"]);
    for (const m of measured) {
      expect(m.whole, `label ${m.text} whole`).toBe(true);
      expect(m.height >= 44, `tab ${m.text} ≥44px tall`).toBe(true);
      expect(m.width >= 44, `tab ${m.text} ≥44px wide`).toBe(true);
    }
    await noSideScroll(page);
    // The Timetable tab reaches the child's week.
    await nav.getByRole("link", { name: "Timetable", exact: true }).click();
    await expect(page).toHaveURL(/\/parent\/timetable/, { timeout: 30_000 });
    await expect(nav.getByRole("link", { name: "Timetable", exact: true })).toHaveAttribute("aria-current", "page");
    await noSideScroll(page);
  } finally {
    setPilot("announcements", false);
    setPilot("daily_diary", false);
    setPilot("parent_pwa", false);
  }
});

test("flag off again: APIs 403, no links, routes 404", async ({ page }) => {
  setPilot("timetable", false);
  const principal = await token("principal", PW);
  const parent = await token("parent", PW);
  expect((await raw("GET", "/timetable", undefined, principal)).status()).toBe(403);
  expect((await raw("GET", `/parent/children/${childIn!.id}/timetable`, undefined, parent)).status()).toBe(403);

  await signIn(page, "principal");
  await page.goto("/home");
  await expect(page.getByRole("link", { name: "Timetable" })).toHaveCount(0);
  await page.goto("/admin/timetable");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
});
