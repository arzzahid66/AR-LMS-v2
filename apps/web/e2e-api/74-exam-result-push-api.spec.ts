import { execSync } from "node:child_process";
import { createECDH, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { expect, test, type APIRequestContext, type BrowserContext, type Page } from "@playwright/test";

// Exam result phone push: at an exams-only school (no attendance alerts,
// live classes, chat, website, announcements or diary) a parent can still
// turn phone alerts on — a quiet hint on /parent/exams while no phone is
// registered, the card on parent Home/More, hint gone once a phone is on,
// back after turning off. Publishing an exam whose papers the child's
// section sat queues exactly that section's parents (generic row, no exam
// name/marks), never staff, and the parent then sees the result. Push
// manager is a stub in the page. Throwaway database only (QA_PSQL, as in
// 73-diary-push).

const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PSQL = process.env.QA_PSQL ?? "";
const S = "al-noor";
const RUN = Date.now().toString(36);
const SHOTS = process.env.SHOTS_DIR;
const EXAM_NAME = `QA exam result ${RUN}`;
// School today in Asia/Karachi (UTC+5, no DST).
const TODAY = new Date(Date.now() + 5 * 3600 * 1000).toISOString().slice(0, 10);

test.skip(!PSQL, "needs a throwaway database (QA_PSQL set)");
test.use({ channel: "chromium" });
test.describe.configure({ mode: "serial", timeout: 180_000 });

let api: APIRequestContext;
let sectionId = "";
let subjectId = "";
let childId = "";
let sessionId = "";
let examDate = TODAY;
let examId = "";

const sql = (statement: string) =>
  execSync(`${PSQL} -v ON_ERROR_STOP=1 -tA`, {
    input: `SET app.user_id = '00000000-0000-0000-0000-000000000000';\nSELECT set_config('app.tenant_id', id::text, false) FROM tenants WHERE slug = '${S}';\n${statement}`,
  }).toString();

/** Exams pair + parent portal on; every other push pair's flag off
 *  (modules stay on so the teacher/parent areas stay open). */
function setExamsOnly(on: boolean) {
  let statement =
    "UPDATE feature_flags SET stage = 'pilot' WHERE key IN ('parent_portal','exams_results') AND stage = 'off';" +
    "INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, 'parent_portal' ON CONFLICT DO NOTHING;";
  for (const flag of ["attendance_alerts", "lms_live_classes", "teacher_parent_chat", "school_website", "announcements", "daily_diary"]) {
    statement += `DELETE FROM feature_flag_tenants WHERE flag_key = '${flag}' AND tenant_id = current_setting('app.tenant_id')::uuid;`;
  }
  for (const mod of ["students", "attendance"]) {
    statement += `INSERT INTO tenant_modules (tenant_id, module_key, enabled) SELECT current_setting('app.tenant_id')::uuid, '${mod}', true ON CONFLICT (tenant_id, module_key) DO UPDATE SET enabled = true;`;
  }
  statement += on
    ? "INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, 'exams_results' ON CONFLICT DO NOTHING;" +
      "INSERT INTO tenant_modules (tenant_id, module_key, enabled) SELECT current_setting('app.tenant_id')::uuid, 'exams', true ON CONFLICT (tenant_id, module_key) DO UPDATE SET enabled = true;"
    : "DELETE FROM feature_flag_tenants WHERE flag_key = 'exams_results' AND tenant_id = current_setting('app.tenant_id')::uuid;";
  sql(statement);
}

const cleanup = () =>
  sql(
    "DELETE FROM push_subscriptions WHERE tenant_id = current_setting('app.tenant_id')::uuid;" +
      // Children first (FKs do not cascade); a published exam cannot be
      // deleted through the API, so the QA exam goes by SQL.
      `DELETE FROM exam_result_notifications WHERE exam_id IN (SELECT id FROM exams WHERE name = '${EXAM_NAME}');` +
      `DELETE FROM exam_marks WHERE paper_id IN (SELECT p.id FROM exam_papers p JOIN exams e ON e.id = p.exam_id WHERE e.name = '${EXAM_NAME}');` +
      `DELETE FROM exam_papers WHERE exam_id IN (SELECT id FROM exams WHERE name = '${EXAM_NAME}');` +
      `DELETE FROM exam_grade_bands WHERE exam_id IN (SELECT id FROM exams WHERE name = '${EXAM_NAME}');` +
      `DELETE FROM exams WHERE tenant_id = current_setting('app.tenant_id')::uuid AND name = '${EXAM_NAME}';`,
  );

async function token(username: string) {
  const res = await api.fetch(`${API}/api/v1/auth/login`, {
    method: "POST",
    data: { username, password: PW },
    headers: { "X-Tenant": S },
  });
  expect(res.ok(), `login ${username}: ${res.status()}`).toBe(true);
  return (await res.json()).access_token as string;
}

async function call(method: string, path: string, username: string, data?: unknown) {
  const res = await api.fetch(`${API}/api/v1${path}`, {
    method,
    data,
    headers: { "X-Tenant": S, Authorization: `Bearer ${await token(username)}` },
  });
  expect(res.ok(), `${method} ${path}: ${res.status()} ${await res.text()}`).toBe(true);
  return res.status() === 204 ? null : res.json();
}

const fakeKeys = () => {
  const ec = createECDH("prime256v1");
  ec.generateKeys();
  return { p256dh: ec.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url") };
};

/** A push manager that lives in this page (as in 72-announcement-push). */
async function fakePush(context: BrowserContext) {
  const endpoint = `https://fcm.googleapis.com/fcm/send/exams-${RUN}-${Math.random().toString(36).slice(2)}`;
  await context.grantPermissions(["notifications"]);
  await context.addInitScript(
    ({ endpoint, keys }) => {
      Object.defineProperty(Notification, "permission", { configurable: true, get: () => "granted" });
      Notification.requestPermission = async () => "granted";
      const make = (key: string) => ({
        endpoint,
        options: { userVisibleOnly: true, applicationServerKey: Uint8Array.from(atob(key), (c) => c.charCodeAt(0)).buffer },
        toJSON: () => ({ endpoint, keys }),
        unsubscribe: async () => {
          localStorage.removeItem("fake_push");
          return true;
        },
      });
      PushManager.prototype.getSubscription = async () => {
        const key = localStorage.getItem("fake_push");
        return key ? (make(key) as unknown as PushSubscription) : null;
      };
      PushManager.prototype.subscribe = async (options) => {
        const key = btoa(String.fromCharCode(...new Uint8Array(options!.applicationServerKey as Uint8Array<ArrayBuffer>)));
        localStorage.setItem("fake_push", key);
        return make(key) as unknown as PushSubscription;
      };
    },
    { endpoint, keys: fakeKeys() },
  );
}

async function signIn(page: Page, username: string) {
  await page.goto(`/login?school=${S}`);
  await page.waitForLoadState("networkidle");
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(PW);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/(home|teacher|admin|parent)$/, { timeout: 30_000 });
}

const noSideScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), page.url()).toBe(true);
const shot = async (page: Page, name: string) => {
  if (SHOTS) {
    mkdirSync(SHOTS, { recursive: true });
    await page.waitForLoadState("networkidle").catch(() => {});
    await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
  }
};

test.beforeAll(async ({ playwright }) => {
  api = await playwright.request.newContext();
  sql("UPDATE users SET must_change_password=false;");
  setExamsOnly(true);
  cleanup();

  // The seeded parent's first enrolled child decides the section under test.
  const children = (await call("GET", "/parent/children", "parent")) as {
    id: string; class_name: string | null; section_name: string | null;
  }[];
  const child = children.find((c) => c.class_name && c.section_name);
  expect(child, "seeded parent has an enrolled child").toBeTruthy();
  childId = child!.id;
  const classes = (await call("GET", "/students/classes", "admin")) as {
    id: string; name: string; subject_ids: string[];
  }[];
  const sections = (await call("GET", "/students/sections", "admin")) as {
    id: string; name: string; class_id: string;
  }[];
  const cls = classes.find((c) => c.name === child!.class_name)!;
  sectionId = sections.find((s) => s.class_id === cls.id && s.name === child!.section_name)!.id;
  subjectId = cls.subject_ids[0] ?? "";
  expect(subjectId, "the child's class teaches a subject").toBeTruthy();

  // Paper date inside the current session (today when it fits, as in 51-exams).
  const sessions = (await call("GET", "/academic-sessions", "principal")) as {
    id: string; starts_on: string; ends_on: string; is_current: boolean;
  }[];
  const current = sessions.find((s) => s.is_current) ?? sessions[0]!;
  sessionId = current.id;
  examDate = TODAY >= current.starts_on && TODAY <= current.ends_on ? TODAY : current.starts_on;
});

test.afterAll(async () => {
  try {
    cleanup();
  } finally {
    setExamsOnly(false);
    await api.dispose();
  }
});

test("exams-only parent: hint, Home/More card, turn on, hint gone, turn off", async ({ page, context }) => {
  expect(await call("GET", "/parent/alerts", "parent")).toMatchObject({
    enabled: true, mute_available: false, phones: 0,
  });

  await fakePush(context);
  await signIn(page, "parent");

  // Where a parent who came for results looks: one quiet line, no card.
  await page.goto(`/parent/exams?child=${childId}`);
  const hint = page.getByTestId("exams-alerts-hint");
  await expect(hint).toContainText(
    "New exam results reach this phone only when phone alerts are on.",
  );
  await expect(hint.getByRole("link", { name: "Turn on alerts" })).toHaveAttribute(
    "href", "/parent/more#phone-alerts",
  );
  await noSideScroll(page);
  await shot(page, "01-parent-exams-hint-360");

  // Urdu RTL of the same hint.
  await context.addCookies([{ name: "fss_locale", value: "ur", url: page.url() }]);
  await page.goto(`/parent/exams?child=${childId}`);
  await expect(hint).toContainText("امتحان کے نئے نتائج اس فون پر صرف تب آتے ہیں");
  await noSideScroll(page);
  await shot(page, "02-parent-exams-hint-360-urdu-rtl");
  await context.addCookies([{ name: "fss_locale", value: "en", url: page.url() }]);

  // Desktop with the hint still up, then the turn-on card on Home too,
  // at an exams-only school.
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/parent/exams?child=${childId}`);
  await expect(hint).toBeVisible();
  await noSideScroll(page);
  await shot(page, "03-parent-exams-hint-desktop");
  await page.goto("/parent");
  await expect(page.getByTestId("alerts-card")).toContainText("Alerts on this phone");
  await noSideScroll(page);
  await page.setViewportSize({ width: 360, height: 800 });

  await page.goto(`/parent/exams?child=${childId}`);
  await hint.getByRole("link", { name: "Turn on alerts" }).click();
  await expect(page).toHaveURL(/\/parent\/more/);
  const card = page.getByTestId("alerts-card");
  await expect(card).toContainText("Get school alerts on this phone even when the app is closed.");
  await expect(card).not.toContainText("present");
  await noSideScroll(page);
  await shot(page, "04-parent-more-exams-only-360");

  await card.getByRole("button", { name: "Turn on alerts" }).click();
  await expect(card).toContainText("Alerts are on for this phone.");
  expect(await call("GET", "/parent/alerts", "parent")).toMatchObject({ phones: 1 });

  // A phone is on now: the hint goes away (desktop too).
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/parent/exams?child=${childId}`);
  await expect(page.getByTestId("exams-alerts-hint")).toHaveCount(0);
  await noSideScroll(page);
  await shot(page, "05-parent-exams-desktop-hint-gone");
  await page.goto("/parent/more");
  await expect(card).toContainText("Alerts are on for this phone.");
  await noSideScroll(page);
  await shot(page, "06-parent-more-desktop");

  // Turn off again: no phone left behind, and the hint returns.
  await page.setViewportSize({ width: 360, height: 800 });
  await card.getByRole("button", { name: "Turn off on this phone" }).click();
  expect(await call("GET", "/parent/alerts", "parent")).toMatchObject({ phones: 0 });
  await page.goto(`/parent/exams?child=${childId}`);
  await expect(page.getByTestId("exams-alerts-hint")).toBeVisible();
  await noSideScroll(page);
});

test("office publishes the exam: the section's parent is queued, staff are not, result visible", async ({ page }) => {
  const exam = await call("POST", "/exams", "principal", { session_id: sessionId, name: EXAM_NAME });
  examId = exam.id as string;
  expect(examId).toBeTruthy();
  await call("POST", `/exams/${examId}/papers`, "principal", {
    section_id: sectionId, subject_id: subjectId, exam_date: examDate,
    start_time: "09:00", end_time: "11:00", total_marks: 100, pass_marks: 33,
  });

  // Nothing queued (and nothing for the parent to see) before publish.
  const before = sql(
    `SELECT count(*) FROM exam_result_notifications WHERE exam_id = '${examId}';`,
  );
  expect(before).toContain("0");

  const published = await call("POST", `/exams/${examId}/publish`, "principal");
  expect(published.is_published).toBe(true);

  const queued = sql(
    "SELECT u.username FROM exam_result_notifications n JOIN users u ON u.id = n.recipient_user_id " +
      `WHERE n.exam_id = '${examId}' ORDER BY u.username;`,
  );
  expect(queued).toContain("parent");
  expect(queued).not.toContain("principal");
  expect(queued).not.toContain("teacher");
  expect(queued).not.toContain("admin");

  await signIn(page, "parent");
  await page.goto(`/parent/exams?child=${childId}`);
  await expect(page.getByText(EXAM_NAME)).toBeVisible();
  await noSideScroll(page);
  await shot(page, "07-parent-exams-result-360");
});
