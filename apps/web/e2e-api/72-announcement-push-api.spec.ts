import { execSync } from "node:child_process";
import { createECDH, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { expect, test, type APIRequestContext, type BrowserContext, type Page } from "@playwright/test";

// Announcement phone push: at an announcements-only school (no attendance
// alerts, live classes, chat or website) a parent and a teacher can still
// turn phone alerts on — a quiet hint on both announcement screens while
// no phone is registered, the card on parent Home/More, and for staff with
// the profile routes off the full card on /home. Hint gone once a phone is
// on. Push manager is a stub in the page. Throwaway database only
// (QA_PSQL, as in 70-push-alerts-coverage).

const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PSQL = process.env.QA_PSQL ?? "";
const S = "al-noor";
const RUN = Date.now().toString(36);
const SHOTS = process.env.SHOTS_DIR;

test.skip(!PSQL, "needs a throwaway database (QA_PSQL set)");
test.use({ channel: "chromium" });
test.describe.configure({ mode: "serial", timeout: 180_000 });

let api: APIRequestContext;

const sql = (statement: string) =>
  execSync(`${PSQL} -v ON_ERROR_STOP=1 -tA`, {
    input: `SET app.user_id = '00000000-0000-0000-0000-000000000000';\nSELECT set_config('app.tenant_id', id::text, false) FROM tenants WHERE slug = '${S}';\n${statement}`,
  }).toString();

/** Announcements pair + parent portal on; every other push pair's flag off
 *  (modules stay on so the teacher/parent areas stay open). */
function setAnnouncementsOnly(on: boolean) {
  let statement =
    "UPDATE feature_flags SET stage = 'pilot' WHERE key IN ('parent_portal','announcements') AND stage = 'off';" +
    "INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, 'parent_portal' ON CONFLICT DO NOTHING;";
  for (const flag of ["attendance_alerts", "lms_live_classes", "teacher_parent_chat", "school_website"]) {
    statement += `DELETE FROM feature_flag_tenants WHERE flag_key = '${flag}' AND tenant_id = current_setting('app.tenant_id')::uuid;`;
  }
  for (const mod of ["students", "attendance"]) {
    statement += `INSERT INTO tenant_modules (tenant_id, module_key, enabled) SELECT current_setting('app.tenant_id')::uuid, '${mod}', true ON CONFLICT (tenant_id, module_key) DO UPDATE SET enabled = true;`;
  }
  statement += on
    ? "INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, 'announcements' ON CONFLICT DO NOTHING;" +
      "INSERT INTO tenant_modules (tenant_id, module_key, enabled) SELECT current_setting('app.tenant_id')::uuid, 'announcements', true ON CONFLICT (tenant_id, module_key) DO UPDATE SET enabled = true;"
    : "DELETE FROM feature_flag_tenants WHERE flag_key = 'announcements' AND tenant_id = current_setting('app.tenant_id')::uuid;";
  sql(statement);
}

function setStaffProfile(on: boolean) {
  sql(
    on
      ? "UPDATE feature_flags SET stage = 'pilot' WHERE key = 'staff_profile' AND stage = 'off';" +
          "INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, 'staff_profile' ON CONFLICT DO NOTHING;"
      : "DELETE FROM feature_flag_tenants WHERE flag_key = 'staff_profile' AND tenant_id = current_setting('app.tenant_id')::uuid;",
  );
}

const cleanup = () =>
  sql("DELETE FROM push_subscriptions WHERE tenant_id = current_setting('app.tenant_id')::uuid;");

async function token(username: string) {
  const res = await api.fetch(`${API}/api/v1/auth/login`, {
    method: "POST",
    data: { username, password: PW },
    headers: { "X-Tenant": S },
  });
  expect(res.ok(), `login ${username}: ${res.status()}`).toBe(true);
  return (await res.json()).access_token as string;
}

async function status(path: string, username: string) {
  const res = await api.fetch(`${API}/api/v1${path}`, {
    headers: { "X-Tenant": S, Authorization: `Bearer ${await token(username)}` },
  });
  expect(res.ok(), `${path}: ${res.status()}`).toBe(true);
  return res.json();
}

const fakeKeys = () => {
  const ec = createECDH("prime256v1");
  ec.generateKeys();
  return { p256dh: ec.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url") };
};

/** A push manager that lives in this page (as in 70-push-alerts-coverage). */
async function fakePush(context: BrowserContext) {
  const endpoint = `https://fcm.googleapis.com/fcm/send/announcement-${RUN}-${Math.random().toString(36).slice(2)}`;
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
  await expect(page).toHaveURL(/\/(parent|teacher)$/, { timeout: 30_000 });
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
  sql("UPDATE users SET must_change_password = false WHERE username IN ('parent', 'teacher') AND tenant_id = current_setting('app.tenant_id')::uuid;");
  setAnnouncementsOnly(true);
  cleanup();
});

test.afterAll(async () => {
  try {
    cleanup();
  } finally {
    setAnnouncementsOnly(false);
    setStaffProfile(true);
    await api.dispose();
  }
});

test("announcements-only parent: hint, Home/More card, turn on, hint gone", async ({ page, context }) => {
  expect(await status("/parent/alerts", "parent")).toMatchObject({ enabled: true, mute_available: false, phones: 0 });

  await fakePush(context);
  await signIn(page, "parent");

  // Where a parent who came for notices looks: one quiet line, no card.
  await page.goto("/parent/announcements");
  const hint = page.getByTestId("announcement-alerts-hint");
  await expect(hint).toContainText("New announcements reach this phone only when phone alerts are on.");
  await expect(hint.getByRole("link", { name: "Turn on alerts" })).toHaveAttribute("href", "/parent/more#phone-alerts");
  await noSideScroll(page);
  await shot(page, "01-parent-announcements-hint-360");

  // Urdu RTL of the same hint.
  await context.addCookies([{ name: "fss_locale", value: "ur", url: page.url() }]);
  await page.goto("/parent/announcements");
  await expect(hint).toContainText("نئے اعلانات اس فون پر صرف تب آتے ہیں");
  await noSideScroll(page);
  await shot(page, "02-parent-announcements-hint-360-urdu-rtl");
  await context.addCookies([{ name: "fss_locale", value: "en", url: page.url() }]);

  // The turn-on card is on Home too, at an announcements-only school.
  await page.goto("/parent");
  await expect(page.getByTestId("alerts-card")).toContainText("Alerts on this phone");
  await noSideScroll(page);

  await page.goto("/parent/announcements");
  await hint.getByRole("link", { name: "Turn on alerts" }).click();
  await expect(page).toHaveURL(/\/parent\/more/);
  const card = page.getByTestId("alerts-card");
  await expect(card).toContainText("Get school alerts on this phone even when the app is closed.");
  await expect(card).not.toContainText("present");
  await noSideScroll(page);
  await shot(page, "03-parent-more-announcements-only-360");

  await card.getByRole("button", { name: "Turn on alerts" }).click();
  await expect(card).toContainText("Alerts are on for this phone.");
  expect(await status("/parent/alerts", "parent")).toMatchObject({ phones: 1 });

  // A phone is on now: the hint goes away (desktop too).
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/parent/announcements");
  await expect(page.getByTestId("announcement-alerts-hint")).toHaveCount(0);
  await noSideScroll(page);
  await shot(page, "04-parent-announcements-desktop-hint-gone");
  await page.goto("/parent/more");
  await expect(card).toContainText("Alerts are on for this phone.");
  await noSideScroll(page);
  await shot(page, "05-parent-more-desktop");

  // Leave no phone behind for the next run.
  await card.getByRole("button", { name: "Turn off on this phone" }).click();
  expect(await status("/parent/alerts", "parent")).toMatchObject({ phones: 0 });
});

test("announcements-only teacher, profile off: inbox hint leads to the full /home card", async ({ page, context }) => {
  setStaffProfile(false);
  try {
    expect(await status("/staff/alerts", "teacher")).toMatchObject({ enabled: true, phones: 0 });

    await fakePush(context);
    await signIn(page, "teacher");

    await page.goto("/teacher/announcements");
    const hint = page.getByTestId("announcement-alerts-hint");
    await expect(hint).toContainText("New announcements reach this phone only when phone alerts are on.");
    // Profile routes are off: never a 404 profile link.
    await expect(hint.getByRole("link", { name: "Turn on alerts" })).toHaveAttribute("href", "/home?alerts=1#phone-alerts");
    await noSideScroll(page);
    await shot(page, "06-teacher-announcements-hint-360");
    await hint.getByRole("link", { name: "Turn on alerts" }).click();
    await expect(page).toHaveURL(/\/home/);

    const card = page.getByTestId("staff-alerts-card");
    await expect(card).toHaveCount(1);
    await expect(card).toContainText("Alerts on this phone");
    await noSideScroll(page);
    await shot(page, "07-teacher-home-announcements-only-360");
    await card.getByRole("button", { name: "Turn on alerts" }).click();
    await expect(card).toContainText("Alerts are on for this phone.");
    expect(await status("/staff/alerts", "teacher")).toMatchObject({ phones: 1 });

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/teacher/announcements");
    await expect(page.getByTestId("announcement-alerts-hint")).toHaveCount(0);
    await noSideScroll(page);
    await shot(page, "08-teacher-announcements-desktop-hint-gone");
    await page.goto("/home?alerts=1"); // explicit arrival: plain /home redirects to /teacher
    await expect(card.getByRole("button", { name: "Turn off on this phone" })).toBeVisible();
    await noSideScroll(page);
    await shot(page, "09-teacher-home-desktop");

    await card.getByRole("button", { name: "Turn off on this phone" }).click();
    expect(await status("/staff/alerts", "teacher")).toMatchObject({ phones: 0 });
  } finally {
    setStaffProfile(true);
  }
});

test("office posts: parent and teacher are queued (not the author) and see the notice", async ({ page }) => {
  const title = `QA holiday notice ${RUN}`;
  const created = await api.fetch(`${API}/api/v1/announcements`, {
    method: "POST",
    headers: { "X-Tenant": S, Authorization: `Bearer ${await token("principal")}` },
    data: { title, body: "School is closed tomorrow.", audience_type: "all" },
  });
  expect(created.ok(), `create: ${created.status()} ${await created.text()}`).toBe(true);
  const id = (await created.json()).id as string;
  try {
    const queued = sql(
      "SELECT u.username FROM announcement_notifications n JOIN users u ON u.id = n.recipient_user_id " +
        `WHERE n.announcement_id = '${id}' ORDER BY u.username;`,
    );
    expect(queued).toContain("parent");
    expect(queued).toContain("teacher");
    expect(queued).not.toContain("principal");

    await signIn(page, "parent");
    await page.goto("/parent/announcements");
    await expect(page.getByText(title)).toBeVisible();
    await noSideScroll(page);
    await shot(page, "10-parent-posted-announcement-360");

    await page.context().clearCookies();
    await page.setViewportSize({ width: 1280, height: 800 });
    await signIn(page, "teacher");
    await page.goto("/teacher/announcements");
    await expect(page.getByText(title)).toBeVisible();
    await noSideScroll(page);
    await shot(page, "11-teacher-posted-announcement-desktop");
  } finally {
    const removed = await api.fetch(`${API}/api/v1/announcements/${id}`, {
      method: "DELETE",
      headers: { "X-Tenant": S, Authorization: `Bearer ${await token("principal")}` },
    });
    expect(removed.ok(), `delete: ${removed.status()}`).toBe(true);
  }
});
