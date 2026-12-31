import { execSync } from "node:child_process";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// Phase 3: LMS live classes (module lms + flag lms_live_classes, pilot
// al-noor) at 360px + desktop: flag off = APIs 403, routes 404; pilot
// on = office schedules a class for the seeded parent's child's
// section, the parent sees it without a Join button (link hidden
// before the window), a class starting in 10 minutes shows Join;
// tapping Join records join attendance (parent sees "Joined at",
// office "Who joined" roster shows the child), cancelling shows
// Cancelled with no join; the
// seeded class teacher schedules her own; accountant no access; flag
// off hides everything again. Throwaway database only (QA_PSQL, as in
// 63-lms-lessons-api.spec.ts); QA rows deleted afterwards.

const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PSQL = process.env.QA_PSQL ?? "";
const S = "al-noor";
const RUN = Date.now().toString(36);
const TITLE = `QA Fractions live ${RUN}`;
const SOON_TITLE = `QA Starting soon ${RUN}`;
const TEACHER_TITLE = `QA Teacher live ${RUN}`;
const MEET = "https://meet.google.com/qa-live-class";
const SHOTS =
  process.env.SCREENSHOT_DIR ??
  `${process.env.HOME}/workspace/AR-LMS-v2-screenshots/phase3-lms-live-classes`;
const shot = async (page: Page, name: string) => {
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

test.skip(!PSQL, "needs a throwaway database (QA_PSQL set)");
test.describe.configure({ mode: "serial", timeout: 240_000 });

let api: APIRequestContext;
let admin = "";
let modulePrior: boolean | null = null;
let flagPrior = { stage: "off", pilot: false };
let childId = "";
let target = { sectionId: "", subjectId: "" };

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
const token = async (username: string, password = PW, school = S) =>
  (await (await raw("POST", "/auth/login", { username, password }, "", school)).json())
    .access_token as string;
const sql = (statement: string) =>
  execSync(`${PSQL} -v ON_ERROR_STOP=1 -tA`, {
    input: `SET app.user_id = '00000000-0000-0000-0000-000000000000';\nSELECT set_config('app.tenant_id', id::text, false) FROM tenants WHERE slug = '${S}';\n${statement}`,
  }).toString();
const lastLine = (out: string) => out.trim().split("\n").pop()?.trim() ?? "";

/** datetime-local value in Pakistan wall time, `hours` from now. */
function pktLocal(hoursFromNow: number): string {
  const when = new Date(Date.now() + hoursFromNow * 3600_000);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(when);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}`;
}

function setPilot(on: boolean) {
  if (on) {
    sql(
      `UPDATE feature_flags SET stage = 'pilot' WHERE key = 'lms_live_classes' AND stage = 'off';` +
        `INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, 'lms_live_classes' ON CONFLICT DO NOTHING;` +
        `INSERT INTO tenant_modules (tenant_id, module_key, enabled) SELECT current_setting('app.tenant_id')::uuid, 'lms', true ON CONFLICT (tenant_id, module_key) DO UPDATE SET enabled = true;`,
    );
  } else {
    sql(
      `DELETE FROM feature_flag_tenants WHERE flag_key = 'lms_live_classes' AND tenant_id = current_setting('app.tenant_id')::uuid;`,
    );
    if (flagPrior.pilot)
      sql(
        `INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, 'lms_live_classes' ON CONFLICT DO NOTHING;`,
      );
    sql(
      `UPDATE feature_flags SET stage = '${flagPrior.stage}' WHERE key = 'lms_live_classes'` +
        (flagPrior.stage === "off"
          ? ` AND NOT EXISTS (SELECT 1 FROM feature_flag_tenants WHERE flag_key = 'lms_live_classes')`
          : "") +
        `;`,
    );
    if (modulePrior === null)
      sql(
        `DELETE FROM tenant_modules WHERE module_key = 'lms' AND tenant_id = current_setting('app.tenant_id')::uuid;`,
      );
    else
      sql(
        `UPDATE tenant_modules SET enabled = ${modulePrior} WHERE module_key = 'lms' AND tenant_id = current_setting('app.tenant_id')::uuid;`,
      );
  }
}

const cleanup = () => {
  sql(
    `DELETE FROM live_class_reminders; DELETE FROM live_class_joins; DELETE FROM live_class_sessions;` +
      `UPDATE users SET must_change_password=true WHERE username = 'teacher';`,
  );
};

test.beforeAll(async ({ playwright }) => {
  api = await playwright.request.newContext();
  admin = await token("admin");
  const prior = lastLine(sql(`SELECT enabled FROM tenant_modules WHERE module_key = 'lms';`));
  modulePrior = prior === "" ? null : prior === "t" || prior === "true";
  flagPrior = {
    stage: lastLine(sql(`SELECT stage FROM feature_flags WHERE key = 'lms_live_classes';`)),
    pilot:
      lastLine(
        sql(
          `SELECT count(*) FROM feature_flag_tenants WHERE flag_key = 'lms_live_classes' AND tenant_id = current_setting('app.tenant_id')::uuid;`,
        ),
      ) !== "0",
  };
  setPilot(false);
  cleanup();

  const parent = await token("parent");
  const children = (await call("GET", "/parent/children", undefined, parent)) as {
    id: string;
    class_name: string | null;
    section_name: string | null;
  }[];
  expect(children.length, "seeded parent has a child").toBeGreaterThanOrEqual(1);
  childId = children[0].id;

  const principal = await token("principal");
  const classes = (await call("GET", "/students/classes", undefined, principal)) as {
    id: string;
    name: string;
    subject_ids: string[];
    sections: { id: string; name: string }[];
  }[];
  const cls = classes.find(
    (c) => c.name === children[0].class_name && c.subject_ids.length > 0 && c.sections.length > 0,
  );
  expect(cls, "child's class has a section and a subject").toBeTruthy();
  const section =
    cls?.sections.find((s) => s.name === children[0].section_name) ?? cls?.sections[0];
  target = { sectionId: section?.id as string, subjectId: cls?.subject_ids[0] as string };
});

test.afterAll(async () => {
  try {
    cleanup();
  } finally {
    setPilot(false);
    await api.dispose();
  }
});

async function signIn(page: Page, username: string, password = PW) {
  await page.context().clearCookies();
  await page.goto(`/login?school=${S}`);
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/(parent|teacher|admin\/(attendance|fees))$/, { timeout: 30_000 });
}
const noSideScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), page.url()).toBe(true);

test("flag off: APIs 403, live class routes 404", async ({ page }) => {
  setPilot(false);
  const principal = await token("principal");
  expect((await raw("GET", "/lms/live-classes", undefined, principal)).status()).toBe(403);
  const parent = await token("parent");
  expect(
    (await raw("GET", `/parent/children/${childId}/live-classes`, undefined, parent)).status(),
  ).toBe(403);
  expect((await raw("GET", "/lms/live-classes", undefined, "")).status()).toBe(401);

  await signIn(page, "principal");
  await page.goto("/admin/live-classes");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
  await signIn(page, "parent");
  await page.goto("/parent/live-classes");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
});

test("office schedules, parent join window, cancel", async ({ page }) => {
  setPilot(true);
  await signIn(page, "principal");
  await page.goto("/admin/live-classes");
  await expect(page.getByRole("heading", { name: "Live classes", exact: true })).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByText("No live classes match.")).toBeVisible();
  await noSideScroll(page);

  const add = page.locator("details").filter({ hasText: "Schedule a live class" });
  if (!(await add.getByLabel("Class title", { exact: true }).isVisible())) {
    await add.locator("summary").click();
  }
  await add.locator('select[name="section_id"]').selectOption(target.sectionId);
  await add.locator('select[name="subject_id"]').selectOption(target.subjectId);
  await add.getByLabel("Class title", { exact: true }).fill(TITLE);
  await add.getByLabel("Meeting link", { exact: true }).fill(MEET);
  await add.getByLabel("Starts", { exact: true }).fill(pktLocal(2));
  await add.getByLabel("Ends", { exact: true }).fill(pktLocal(2.75));
  await shot(page, "01-office-schedule-360");
  await add.getByRole("button", { name: "Save live class", exact: true }).click();
  const row = page.getByTestId("live-class").filter({ hasText: TITLE });
  await expect(row).toHaveCount(1, { timeout: 30_000 });
  await expect(row).toContainText("Scheduled");
  await expect(row.getByTestId("live-reminder-chip")).toContainText(
    /Reminder set · 15 min before · \d+ (person|people)/,
  );
  await expect(page.getByText("1 live class", { exact: true })).toBeVisible();
  await expect(row.getByRole("link", { name: "Open meeting link" })).toHaveAttribute("href", MEET);
  await noSideScroll(page);
  await shot(page, "02-office-list-360");

  // Desktop office list.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/admin/live-classes");
  await expect(page.getByTestId("live-class").filter({ hasText: TITLE })).toHaveCount(1, {
    timeout: 30_000,
  });
  await noSideScroll(page);
  await shot(page, "03-office-list-desktop");
  await page.setViewportSize({ width: 360, height: 800 });

  // A class starting in 10 minutes, same teacher (via API): the parent
  // gets Join for it, but not for the later one — no link leaks early.
  const principal = await token("principal");
  const sessions = (await call("GET", "/lms/live-classes", undefined, principal)) as {
    id: string;
    teacher_id: string;
    title: string;
  }[];
  const later = sessions.find((s) => s.title === TITLE);
  expect(later).toBeTruthy();
  const start = new Date(Date.now() + 10 * 60_000);
  await call(
    "POST",
    "/lms/live-classes",
    {
      section_id: target.sectionId,
      subject_id: target.subjectId,
      teacher_id: later?.teacher_id,
      title: SOON_TITLE,
      meeting_url: MEET,
      starts_at: start.toISOString(),
      ends_at: new Date(start.getTime() + 30 * 60_000).toISOString(),
    },
    principal,
  );

  await signIn(page, "parent");
  await page.goto(`/parent/live-classes?child=${childId}`);
  await expect(page.getByRole("heading", { name: "Live classes", exact: true })).toBeVisible({
    timeout: 30_000,
  });
  const laterRow = page.getByTestId("parent-live-class").filter({ hasText: TITLE });
  await expect(laterRow).toHaveCount(1, { timeout: 30_000 });
  await expect(laterRow.getByRole("button", { name: "Join class" })).toHaveCount(0);
  await expect(laterRow).toContainText("Join button opens 15 minutes before");
  await expect(laterRow.getByTestId("live-reminder-parent")).toContainText(
    "phone reminder 15 minutes before",
  );
  const soonRow = page.getByTestId("parent-live-class").filter({ hasText: SOON_TITLE });
  await expect(soonRow.getByRole("button", { name: "Join class" })).toBeVisible();
  // Inside the join window the reminder is already due: no stale hint.
  await expect(soonRow.getByTestId("live-reminder-parent")).toHaveCount(0);
  await expect(soonRow).toContainText("Tapping Join tells the teacher");
  await noSideScroll(page);
  await shot(page, "04-parent-live-classes-360");

  // Tap Join: the tap is recorded, the meeting opens in a new tab
  // (kept off the real Meet by aborting that host), card shows Joined.
  await page.context().route("https://meet.google.com/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<title>Meeting</title>meeting" }),
  );
  const popupPromise = page.waitForEvent("popup");
  await soonRow.getByRole("button", { name: "Join class" }).click();
  const popup = await popupPromise;
  await popup.waitForURL(/meet\.google\.com/, { timeout: 30_000 });
  await popup.close();
  await expect(soonRow.getByTestId("live-joined")).toContainText("Joined at", { timeout: 30_000 });
  await shot(page, "08-parent-joined-360");

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/parent/live-classes?child=${childId}`);
  await expect(page.getByTestId("parent-live-class").filter({ hasText: SOON_TITLE })).toHaveCount(1, {
    timeout: 30_000,
  });
  await noSideScroll(page);
  await shot(page, "05-parent-live-classes-desktop");
  await page.setViewportSize({ width: 360, height: 800 });

  // Office roster: who tapped Join for the soon class (360 + desktop).
  await signIn(page, "principal");
  await page.goto("/admin/live-classes");
  const soonOfficeRow = page.getByTestId("live-class").filter({ hasText: SOON_TITLE });
  await expect(soonOfficeRow.getByTestId("live-attendance-toggle")).toContainText("Who joined");
  await soonOfficeRow.getByTestId("live-attendance-toggle").click();
  const panel = page.getByTestId("live-attendance");
  await expect(panel).toBeVisible({ timeout: 30_000 });
  await expect(panel).toContainText("joined");
  await expect(panel).toContainText("Joined at");
  await expect(panel).toContainText("tapped Join in the app");
  await noSideScroll(page);
  await shot(page, "09-office-attendance-360");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(page.url());
  await expect(page.getByTestId("live-attendance")).toBeVisible({ timeout: 30_000 });
  await noSideScroll(page);
  await shot(page, "10-office-attendance-desktop");
  await page.setViewportSize({ width: 360, height: 800 });

  // Cancel the later class from the office: parent sees Cancelled, no join.
  await signIn(page, "principal");
  await page.goto("/admin/live-classes");
  const cancelRow = page.getByTestId("live-class").filter({ hasText: TITLE });
  await cancelRow.getByRole("button", { name: "Cancel this class", exact: true }).click();
  await cancelRow.getByRole("button", { name: "Tap again to confirm", exact: true }).click();
  await expect(cancelRow).toContainText("Cancelled", { timeout: 30_000 });

  await signIn(page, "parent");
  await page.goto(`/parent/live-classes?child=${childId}`);
  const cancelledRow = page.getByTestId("parent-live-class").filter({ hasText: TITLE });
  await expect(cancelledRow).toContainText("Cancelled", { timeout: 30_000 });
  await expect(cancelledRow.getByRole("button", { name: "Join class" })).toHaveCount(0);
  await noSideScroll(page);
});

test("teacher schedules her own; accountant no access", async ({ page }) => {
  sql(`UPDATE users SET must_change_password=false WHERE username = 'teacher';`);
  await signIn(page, "teacher");
  await page.goto("/teacher/live-classes");
  await expect(page.getByRole("heading", { name: "Live classes", exact: true })).toBeVisible({
    timeout: 30_000,
  });
  const add = page.locator("details").filter({ hasText: "Schedule a live class" });
  if (!(await add.getByLabel("Class title", { exact: true }).isVisible())) {
    await add.locator("summary").click();
  }
  await add.getByLabel("Class title", { exact: true }).fill(TEACHER_TITLE);
  await add.getByLabel("Meeting link", { exact: true }).fill(MEET);
  await add.getByLabel("Starts", { exact: true }).fill(pktLocal(5));
  await add.getByLabel("Ends", { exact: true }).fill(pktLocal(5.75));
  await add.getByRole("button", { name: "Save live class", exact: true }).click();
  const row = page.getByTestId("live-class").filter({ hasText: TEACHER_TITLE });
  await expect(row).toHaveCount(1, { timeout: 30_000 });
  await expect(row).toContainText("Scheduled");
  // The turn-on card for the reminder sits on the teacher's live-classes page.
  await expect(page.getByTestId("staff-alerts-card")).toContainText("Alerts on this phone");
  await expect(row.getByTestId("live-reminder-chip")).toBeVisible();
  await noSideScroll(page);
  await shot(page, "06-teacher-live-classes-360");

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/teacher/live-classes");
  await expect(page.getByTestId("live-class").filter({ hasText: TEACHER_TITLE })).toHaveCount(1, {
    timeout: 30_000,
  });
  await shot(page, "07-teacher-live-classes-desktop");
  await page.setViewportSize({ width: 360, height: 800 });

  await signIn(page, "accountant");
  await page.goto("/admin/live-classes");
  await expect(page.getByText(/No access|not have permission|do not have access/i).first()).toBeVisible({
    timeout: 30_000,
  });
  const accountant = await token("accountant");
  expect((await raw("GET", "/lms/live-classes", undefined, accountant)).status()).toBe(403);
});

test("flag off hides everything again", async ({ page }) => {
  setPilot(false);
  const principal = await token("principal");
  expect((await raw("GET", "/lms/live-classes", undefined, principal)).status()).toBe(403);
  await signIn(page, "principal");
  await page.goto("/admin/live-classes");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
  await signIn(page, "parent");
  await page.goto("/parent/live-classes");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
});
