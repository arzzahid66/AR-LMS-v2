import { execSync } from "node:child_process";
import { createECDH, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { expect, test, type APIRequestContext, type BrowserContext, type Page } from "@playwright/test";

// Fee challan phone push: at a fees-only school (fees module + parent
// portal, no attendance alerts, live classes, chat, website,
// announcements, diary, exams or leave flags) a parent can still turn
// phone alerts on — a quiet hint on /parent/fees while no phone is
// registered, the card on parent Home/More, hint gone once a phone is on,
// back after turning off. The office generating challans queues exactly
// the parents who may read each new challan (generic row, no amount or
// month), never staff, and the parent then sees the challan. Push manager
// is a stub in the page. Throwaway database only (QA_PSQL, as in
// 74-exam-result-push).

const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PSQL = process.env.QA_PSQL ?? "";
const S = "al-noor";
const RUN = Date.now().toString(36);
const SHOTS = process.env.SHOTS_DIR;
// Next month (Karachi): a period the seed has not issued yet; cleanup
// removes this spec's challans for it before and after the run.
const nowKarachi = new Date(Date.now() + 5 * 3600 * 1000);
const next = new Date(Date.UTC(nowKarachi.getUTCFullYear(), nowKarachi.getUTCMonth() + 1, 1));
const PERIOD = next.toISOString().slice(0, 7);
const DUE = `${PERIOD}-10`;

test.skip(!PSQL, "needs a throwaway database (QA_PSQL set)");
test.use({ channel: "chromium" });
test.describe.configure({ mode: "serial", timeout: 180_000 });

let api: APIRequestContext;
let childId = "";
let classId = "";

const sql = (statement: string) =>
  execSync(`${PSQL} -v ON_ERROR_STOP=1 -tA`, {
    input: `SET app.user_id = '00000000-0000-0000-0000-000000000000';\nSELECT set_config('app.tenant_id', id::text, false) FROM tenants WHERE slug = '${S}';\n${statement}`,
  }).toString();

/** Fees module + parent portal on; every other push pair's flag off
 *  (modules stay on so the teacher/parent areas stay open). */
function setFeesOnly(on: boolean) {
  let statement =
    "UPDATE feature_flags SET stage = 'pilot' WHERE key = 'parent_portal' AND stage = 'off';" +
    "INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, 'parent_portal' ON CONFLICT DO NOTHING;";
  for (const flag of [
    "attendance_alerts",
    "lms_live_classes",
    "teacher_parent_chat",
    "school_website",
    "announcements",
    "daily_diary",
    "exams_results",
    "leave_requests",
  ]) {
    statement += `DELETE FROM feature_flag_tenants WHERE flag_key = '${flag}' AND tenant_id = current_setting('app.tenant_id')::uuid;`;
  }
  for (const mod of ["students", "attendance"]) {
    statement += `INSERT INTO tenant_modules (tenant_id, module_key, enabled) SELECT current_setting('app.tenant_id')::uuid, '${mod}', true ON CONFLICT (tenant_id, module_key) DO UPDATE SET enabled = true;`;
  }
  statement += on
    ? "INSERT INTO tenant_modules (tenant_id, module_key, enabled) SELECT current_setting('app.tenant_id')::uuid, 'fees', true ON CONFLICT (tenant_id, module_key) DO UPDATE SET enabled = true;"
    : "";
  sql(statement);
}

const cleanup = () =>
  sql(
    "DELETE FROM push_subscriptions WHERE tenant_id = current_setting('app.tenant_id')::uuid;" +
      // Children first (FKs do not cascade); this spec's period only.
      `DELETE FROM fee_challan_notifications WHERE challan_id IN (SELECT id FROM fee_challans WHERE period = '${PERIOD}');` +
      `DELETE FROM payment_allocations WHERE challan_id IN (SELECT id FROM fee_challans WHERE period = '${PERIOD}');` +
      `DELETE FROM fee_challan_items WHERE challan_id IN (SELECT id FROM fee_challans WHERE period = '${PERIOD}');` +
      `DELETE FROM fee_challan_previous WHERE challan_id IN (SELECT id FROM fee_challans WHERE period = '${PERIOD}') OR source_challan_id IN (SELECT id FROM fee_challans WHERE period = '${PERIOD}');` +
      `DELETE FROM fee_challans WHERE tenant_id = current_setting('app.tenant_id')::uuid AND period = '${PERIOD}';`,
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
  const endpoint = `https://fcm.googleapis.com/fcm/send/fees-${RUN}-${Math.random().toString(36).slice(2)}`;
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
  setFeesOnly(true);
  cleanup();

  // The seeded parent's first child and that child's class (fee structure
  // seeded for it, as in 57-online-fees).
  const children = (await call("GET", "/parent/children", "parent")) as { id: string }[];
  expect(children.length, "seeded parent has a child").toBeGreaterThanOrEqual(1);
  childId = children[0]!.id;
  const student = await call("GET", `/fees/students/${childId}`, "admin");
  classId = student.class_id as string;
  expect(classId, "the child's class").toBeTruthy();
});

test.afterAll(async () => {
  try {
    cleanup();
  } finally {
    setFeesOnly(false);
    await api.dispose();
  }
});

test("fees-only parent: hint, Home/More card, turn on, hint gone, turn off", async ({ page, context }) => {
  expect(await call("GET", "/parent/alerts", "parent")).toMatchObject({
    enabled: true, mute_available: false, phones: 0,
  });

  await fakePush(context);
  await signIn(page, "parent");

  // Where a parent who came for fees looks: one quiet line, no card.
  await page.goto(`/parent/fees?child=${childId}`);
  const hint = page.getByTestId("fees-alerts-hint");
  await expect(hint).toContainText(
    "New fee challans reach this phone only when phone alerts are on.",
  );
  await expect(hint.getByRole("link", { name: "Turn on alerts" })).toHaveAttribute(
    "href", "/parent/more#phone-alerts",
  );
  await noSideScroll(page);
  await shot(page, "01-parent-fees-hint-360");

  // Urdu RTL of the same hint.
  await context.addCookies([{ name: "fss_locale", value: "ur", url: page.url() }]);
  await page.goto(`/parent/fees?child=${childId}`);
  await expect(hint).toContainText("نئے فیس چالان اس فون پر صرف تب آتے ہیں");
  await noSideScroll(page);
  await shot(page, "02-parent-fees-hint-360-urdu-rtl");
  await context.addCookies([{ name: "fss_locale", value: "en", url: page.url() }]);

  // Desktop with the hint still up, then the turn-on card on Home too,
  // at a fees-only school.
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/parent/fees?child=${childId}`);
  await expect(hint).toBeVisible();
  await noSideScroll(page);
  await shot(page, "03-parent-fees-hint-desktop");
  await page.goto("/parent");
  await expect(page.getByTestId("alerts-card")).toContainText("Alerts on this phone");
  await noSideScroll(page);
  await page.setViewportSize({ width: 360, height: 800 });

  await page.goto(`/parent/fees?child=${childId}`);
  await hint.getByRole("link", { name: "Turn on alerts" }).click();
  await expect(page).toHaveURL(/\/parent\/more/);
  const card = page.getByTestId("alerts-card");
  await expect(card).toContainText("Get school alerts on this phone even when the app is closed.");
  await expect(card).not.toContainText("present");
  await noSideScroll(page);
  await shot(page, "04-parent-more-fees-only-360");

  await card.getByRole("button", { name: "Turn on alerts" }).click();
  await expect(card).toContainText("Alerts are on for this phone.");
  expect(await call("GET", "/parent/alerts", "parent")).toMatchObject({ phones: 1 });

  // A phone is on now: the hint goes away (desktop too).
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/parent/fees?child=${childId}`);
  await expect(page.getByTestId("fees-alerts-hint")).toHaveCount(0);
  await noSideScroll(page);
  await shot(page, "05-parent-fees-desktop-hint-gone");
  await page.goto("/parent/more");
  await expect(card).toContainText("Alerts are on for this phone.");
  await noSideScroll(page);
  await shot(page, "06-parent-more-desktop");

  // Turn off again: no phone left behind, and the hint returns.
  await page.setViewportSize({ width: 360, height: 800 });
  await card.getByRole("button", { name: "Turn off on this phone" }).click();
  expect(await call("GET", "/parent/alerts", "parent")).toMatchObject({ phones: 0 });
  await page.goto(`/parent/fees?child=${childId}`);
  await expect(page.getByTestId("fees-alerts-hint")).toBeVisible();
  await noSideScroll(page);
});

test("office generates challans: the child's parent is queued, staff are not, challan visible", async ({ page }) => {
  const before = sql(
    `SELECT count(*) FROM fee_challan_notifications n JOIN fee_challans c ON c.id = n.challan_id WHERE c.period = '${PERIOD}';`,
  );
  expect(before).toContain("0");

  const made = await call("POST", "/fees/challans/generate", "admin", {
    class_id: classId,
    period: PERIOD,
    due_date: DUE,
  });
  expect(made.created, "challans issued").toBeGreaterThan(0);

  const queued = sql(
    "SELECT u.username FROM fee_challan_notifications n JOIN users u ON u.id = n.recipient_user_id " +
      `JOIN fee_challans c ON c.id = n.challan_id WHERE c.period = '${PERIOD}' ORDER BY u.username;`,
  );
  expect(queued).toContain("parent");
  expect(queued).not.toContain("principal");
  expect(queued).not.toContain("teacher");
  expect(queued).not.toContain("admin");
  expect(queued).not.toContain("accountant");

  await signIn(page, "parent");
  await page.goto(`/parent/fees?child=${childId}`);
  await expect(page.getByTestId("fees-card")).toBeVisible();
  await noSideScroll(page);
  await shot(page, "07-parent-fees-challan-360");
});
