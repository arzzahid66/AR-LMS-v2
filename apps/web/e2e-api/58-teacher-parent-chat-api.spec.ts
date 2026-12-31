import { execSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// Phase 2: teacher–parent chat (module chat + flag teacher_parent_chat, pilot
// al-noor, parent also needs parent_portal) at 360px: flag off = APIs 403, no
// links, routes 404; pilot on = parent sees contacts (class teacher + office),
// starts a thread and sends, teacher inbox shows unread, opens (read) and
// replies, parent sees the reply + Seen; office sets quiet hours (window in
// the past) and the parent send shows the quiet notice; parent reports, admin
// moderation is read-only, resolves the report, blocks (parent cannot send)
// and unblocks; flag off hides everything again. Turns the flag/module on/off
// on al-noor, relinks one staff record to a temp teacher login and creates QA
// chat rows (all restored or deleted afterwards): throwaway database only.
// QA_PSQL = a psql command, as in 49-diary-api.spec.ts.

const PW = "fss-dev-pass-2026";
const OWN = "Chat-own-pass-77!";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PSQL = process.env.QA_PSQL ?? "";
const SHOTS = process.env.SCREENSHOT_DIR ?? "";
const S = "al-noor";
const RUN = Date.now().toString(36);
const teacherUser = `chat-t-${RUN}`;
const PARENT_MSG = `QA parent message ${RUN}`;
const TEACHER_MSG = `QA teacher reply ${RUN}`;
const QUIET_MSG = `QA quiet message ${RUN}`;

test.skip(!PSQL, "needs a throwaway database (QA_PSQL set)");
test.describe.configure({ mode: "serial", timeout: 240_000 });

let api: APIRequestContext;
let admin = "";
let modulePrior: boolean | null = null;
let settingsPrior = "";
let staffId = "";
let staffUserPrior = "";
let child = { id: "", name: "" };
let conversationId = "";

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
      ? `UPDATE feature_flags SET stage = 'pilot' WHERE key = 'teacher_parent_chat' AND stage = 'off';` +
          `INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, 'teacher_parent_chat' ON CONFLICT DO NOTHING;` +
          `INSERT INTO tenant_modules (tenant_id, module_key, enabled) SELECT current_setting('app.tenant_id')::uuid, 'chat', true ON CONFLICT (tenant_id, module_key) DO UPDATE SET enabled = true;`
      : `DELETE FROM feature_flag_tenants WHERE flag_key = 'teacher_parent_chat' AND tenant_id = current_setting('app.tenant_id')::uuid;`,
  );
const flagOff = () =>
  sql(`UPDATE feature_flags SET stage = 'off' WHERE key = 'teacher_parent_chat' AND NOT EXISTS (SELECT 1 FROM feature_flag_tenants WHERE flag_key = 'teacher_parent_chat');`);
const restoreModule = () => {
  if (modulePrior === null) sql(`DELETE FROM tenant_modules WHERE module_key = 'chat' AND tenant_id = current_setting('app.tenant_id')::uuid;`);
  else sql(`UPDATE tenant_modules SET enabled = ${modulePrior} WHERE module_key = 'chat' AND tenant_id = current_setting('app.tenant_id')::uuid;`);
};
const cleanup = () => {
  if (staffId) sql(`UPDATE staff SET user_id = ${staffUserPrior ? `'${staffUserPrior}'` : "NULL"} WHERE id = '${staffId}';`);
  sql(
    // Children first (FKs do not cascade). Chat rows on the pilot school are
    // this spec's QA rows (the feature ships flag-off).
    `DELETE FROM chat_notifications;` +
      `DELETE FROM chat_reports;` +
      `DELETE FROM chat_reads;` +
      `DELETE FROM chat_messages;` +
      `DELETE FROM chat_conversations;` +
      (settingsPrior
        ? `UPDATE chat_settings SET quiet_enabled = ${settingsPrior.split("|")[0] === "t"}, office_days = '${settingsPrior.split("|")[1]}', office_start = '${settingsPrior.split("|")[2]}', office_end = '${settingsPrior.split("|")[3]}';`
        : `DELETE FROM chat_settings;`) +
      `DELETE FROM refresh_tokens WHERE user_id IN (SELECT id FROM users WHERE username = '${teacherUser}');` +
      `DELETE FROM user_roles WHERE user_id IN (SELECT id FROM users WHERE username = '${teacherUser}');` +
      `DELETE FROM users WHERE username = '${teacherUser}';`,
  );
};

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}

test.beforeAll(async ({ playwright }) => {
  api = await playwright.request.newContext();
  admin = await token("admin", PW);
  flag(false);
  flagOff();
  // sql() also prints the set_config tenant id, so an empty SELECT's last
  // line is that id, not "": only a t/f (module) or a |-joined row
  // (settings) counts as a prior value (QA fix, first run has neither).
  const prior = lastLine(sql(`SELECT enabled FROM tenant_modules WHERE module_key = 'chat';`));
  modulePrior = prior === "t" || prior === "true" ? true : prior === "f" || prior === "false" ? false : null;
  const settings = lastLine(sql(`SELECT quiet_enabled || '|' || office_days || '|' || office_start || '|' || office_end FROM chat_settings;`));
  settingsPrior = settings.includes("|") ? settings : "";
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

test("flag off: APIs 403, no links, chat routes 404", async ({ page }) => {
  flag(false);
  expect((await raw("GET", "/chat/conversations")).status()).toBe(403);
  const parent = await token("parent", PW);
  expect((await raw("GET", `/parent/children/${child.id}/chat/contacts`, undefined, parent)).status()).toBe(403);

  await signIn(page, "parent");
  await expect(page.getByRole("link", { name: "Messages", exact: true })).toHaveCount(0);
  await page.goto("/parent/chat");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });

  await signIn(page, teacherUser, OWN);
  await page.goto("/teacher/chat");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });

  await signIn(page, "admin");
  await page.goto("/admin/chat");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
});

test("parent starts a thread with the class teacher and sends", async ({ page }) => {
  flag(true);
  await signIn(page, "parent");
  await page.goto(`/parent/chat?child=${child.id}`);
  await expect(page.getByRole("heading", { name: "Messages", exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Class teacher").first()).toBeVisible(); // badge + role subtitle
  // Moderation transparency line for parents (security S7).
  await expect(page.getByTestId("chat-moderation-notice")).toContainText(
    "The school office can read these conversations for safety.",
  );
  await expect(page.getByTestId("chat-contact").filter({ hasText: "School office" })).toBeVisible();
  // Messages is a daily tab: visible at 360px without scrolling the nav sideways,
  // so its unread badge can be seen (crowded bottom bar / pill row alike).
  const messagesTab = await page.getByRole("link", { name: /^Messages/ }).first().boundingBox();
  expect(messagesTab, "Messages tab on screen").toBeTruthy();
  expect(messagesTab!.x + messagesTab!.width).toBeLessThanOrEqual(360);
  await noSideScroll(page);
  await shot(page, "01-parent-contacts-360");

  // First contact with a Message button is the class teacher (sorted first).
  await page.getByRole("button", { name: /^Open conversation with/ }).first().click();
  await expect(page).toHaveURL(/\/parent\/chat\/[0-9a-f-]{36}/, { timeout: 30_000 });
  conversationId = page.url().match(/\/parent\/chat\/([0-9a-f-]{36})/)![1];
  await page.getByLabel("Write a message…").fill(PARENT_MSG);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByTestId("chat-thread")).toContainText(PARENT_MSG, { timeout: 30_000 });
  // Offline send fails plainly: note shown, typed text kept, nothing queued.
  await page.context().setOffline(true);
  await page.getByLabel("Write a message…").fill(`offline ${RUN}`);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText(/connection dropped/)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByLabel("Write a message…")).toHaveValue(`offline ${RUN}`);
  await page.context().setOffline(false);
  await page.getByLabel("Write a message…").fill("");
  await noSideScroll(page);
  await shot(page, "02-parent-thread-360");
});

test("teacher inbox unread, open marks read, reply; parent sees Seen", async ({ page }) => {
  await signIn(page, teacherUser, OWN);
  await page.goto("/teacher/chat");
  const row = page.getByTestId("chat-conversation-row").filter({ hasText: PARENT_MSG });
  await expect(row).toBeVisible({ timeout: 30_000 });
  // Same transparency line for teachers (security S7).
  await expect(page.getByTestId("chat-moderation-notice")).toContainText(
    "The school office can read these conversations for safety.",
  );
  await expect(row.getByTestId("chat-unread-badge")).toHaveText("1");
  await noSideScroll(page);
  await shot(page, "03-teacher-inbox-360");
  await row.click();
  await expect(page.getByTestId("chat-thread")).toContainText(PARENT_MSG, { timeout: 30_000 });
  // Read-on-open: the API now reports no unread for the teacher.
  await expect
    .poll(async () => {
      const teacher = await token(teacherUser);
      const list = (await call("GET", "/chat/conversations?unread_only=true", undefined, teacher)) as unknown[];
      return list.length;
    }, { timeout: 30_000 })
    .toBe(0);
  await page.getByLabel("Write a message…").fill(TEACHER_MSG);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByTestId("chat-thread")).toContainText(TEACHER_MSG, { timeout: 30_000 });
  await shot(page, "04-teacher-thread-360");

  await signIn(page, "parent");
  await page.goto(`/parent/chat/${conversationId}?child=${child.id}`);
  await expect(page.getByTestId("chat-thread")).toContainText(TEACHER_MSG, { timeout: 30_000 });
  await expect(page.getByTestId("chat-thread")).toContainText("Seen"); // teacher read the parent's message
  await shot(page, "05-parent-reply-360");
});

test("office quiet hours: parent send shows the quiet notice", async ({ page }) => {
  await signIn(page, "admin");
  await page.goto("/admin/chat/settings");
  await expect(page.getByRole("heading", { name: "Office hours" })).toBeVisible({ timeout: 30_000 });
  // A window that is always in the past: quiet right now, whatever the clock.
  for (const day of ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]) {
    await page.getByLabel(day).check();
  }
  await page.getByLabel("Opens at").fill("00:00");
  await page.getByLabel("Closes at").fill("00:01");
  await page.getByLabel(/Quiet hours/).check();
  await page.getByRole("button", { name: "Save office hours" }).click();
  await expect(page.getByText("Office hours saved.")).toBeVisible({ timeout: 30_000 });
  await noSideScroll(page);
  await shot(page, "06-office-settings-360");

  await signIn(page, "parent");
  await page.goto(`/parent/chat/${conversationId}?child=${child.id}`);
  await expect(page.getByTestId("chat-quiet-notice")).toContainText("Outside office hours", { timeout: 30_000 });
  await page.getByLabel("Write a message…").fill(QUIET_MSG);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText(/Sent\. It is outside office hours/)).toBeVisible({ timeout: 30_000 });
  await shot(page, "07-parent-quiet-360");

  // Restore a normal window through the same form.
  await signIn(page, "admin");
  await page.goto("/admin/chat/settings");
  await page.getByLabel("Sunday").uncheck();
  await page.getByLabel("Opens at").fill("08:00");
  await page.getByLabel("Closes at").fill("16:00");
  await page.getByRole("button", { name: "Save office hours" }).click();
  await expect(page.getByText("Office hours saved.")).toBeVisible({ timeout: 30_000 });
});

test("report, moderation read-only, resolve, block and unblock", async ({ page }) => {
  await signIn(page, "parent");
  await page.goto(`/parent/chat/${conversationId}?child=${child.id}`);
  const report = page.getByTestId("chat-report").last();
  await report.locator("summary").click();
  await report.getByLabel("What is wrong?").fill(`QA report ${RUN}`);
  await report.getByRole("button", { name: "Send report" }).click();
  await expect(page.getByText("Report sent to the school office.")).toBeVisible({ timeout: 30_000 });

  await signIn(page, "admin");
  await page.goto("/admin/chat/reports");
  const card = page.getByTestId("chat-report-card").filter({ hasText: `QA report ${RUN}` });
  await expect(card).toBeVisible({ timeout: 30_000 });
  await noSideScroll(page);
  await shot(page, "08-office-reports-360");
  await card.getByRole("link", { name: "Read conversation" }).click();
  await expect(page.getByText(/Read-only/)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("chat-send-form")).toHaveCount(0); // moderator cannot inject
  await expect(page.getByTestId("chat-thread")).toContainText(PARENT_MSG);
  await shot(page, "09-moderation-thread-360");

  await page.goto("/admin/chat/reports");
  await card.getByLabel("Resolution note (optional)").fill("Checked with both sides");
  await card.getByRole("button", { name: "Mark resolved" }).click();
  await expect(page.getByText("Report resolved.")).toBeVisible({ timeout: 30_000 });

  await page.goto(`/admin/chat/moderation/${conversationId}`);
  await page.getByLabel("Reason (both sides can see it)").fill(`QA block ${RUN}`);
  await page.getByRole("button", { name: "Block conversation" }).click();
  await expect(page.getByText("Conversation blocked.")).toBeVisible({ timeout: 30_000 });

  await signIn(page, "parent");
  await page.goto(`/parent/chat/${conversationId}?child=${child.id}`);
  await expect(page.getByTestId("chat-blocked-notice")).toContainText(`QA block ${RUN}`, { timeout: 30_000 });
  await expect(page.getByTestId("chat-send-form")).toHaveCount(0);
  await shot(page, "10-parent-blocked-360");

  await signIn(page, "admin");
  await page.goto(`/admin/chat/moderation/${conversationId}`);
  await page.getByRole("button", { name: "Unblock conversation" }).click();
  await expect(page.getByText("Conversation unblocked.")).toBeVisible({ timeout: 30_000 });
});

test("flag off hides everything again", async ({ page }) => {
  flag(false);
  expect((await raw("GET", "/chat/conversations")).status()).toBe(403);
  await signIn(page, "parent");
  await page.goto("/parent/chat");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
  await signIn(page, "admin");
  await page.goto("/admin/chat/moderation");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
});
