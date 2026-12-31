import { execSync } from "node:child_process";
import { createECDH, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { expect, test, type APIRequestContext, type BrowserContext, type Page } from "@playwright/test";

// Leave request phone push: at a leave-only school (attendance module +
// leave_requests + parent portal; no attendance alerts, live classes,
// chat, website, announcements, diary or exams) a parent and the staff
// who may decide can still turn phone alerts on — a quiet hint on
// /parent/attendance/leave and on both leave inboxes while no phone is
// registered, the card on parent Home/More and on My profile (reachable
// for an office decider with no staff record), hint gone once a phone is
// on, back after turning off. A parent submit queues exactly the
// deciders (generic row, no child/reason), a decision queues the child's
// guardian parent, and the parent then sees the decision. Push manager
// is a stub in the page. Throwaway database only (QA_PSQL, as in
// 74-exam-result-push).

const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PSQL = process.env.QA_PSQL ?? "";
const S = "al-noor";
const RUN = Date.now().toString(36);
const SHOTS = process.env.SHOTS_DIR;
const REASON = `QA leave ${RUN}`;

test.skip(!PSQL, "needs a throwaway database (QA_PSQL set)");
test.use({ channel: "chromium" });
test.describe.configure({ mode: "serial", timeout: 180_000 });

let api: APIRequestContext;
let childId = "";

const sql = (statement: string) =>
  execSync(`${PSQL} -v ON_ERROR_STOP=1 -tA`, {
    input: `SET app.user_id = '00000000-0000-0000-0000-000000000000';\nSELECT set_config('app.tenant_id', id::text, false) FROM tenants WHERE slug = '${S}';\n${statement}`,
  }).toString();

/** Leave pair + parent portal on; every other push pair's flag off
 *  (modules stay on so the teacher/parent areas stay open). */
function setLeaveOnly(on: boolean) {
  let statement =
    "UPDATE feature_flags SET stage = 'pilot' WHERE key IN ('parent_portal','leave_requests','staff_profile') AND stage = 'off';" +
    "INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, 'parent_portal' ON CONFLICT DO NOTHING;" +
    "INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, 'staff_profile' ON CONFLICT DO NOTHING;";
  for (const flag of ["attendance_alerts", "lms_live_classes", "teacher_parent_chat", "school_website", "announcements", "daily_diary", "exams_results"]) {
    statement += `DELETE FROM feature_flag_tenants WHERE flag_key = '${flag}' AND tenant_id = current_setting('app.tenant_id')::uuid;`;
  }
  for (const mod of ["students", "attendance"]) {
    statement += `INSERT INTO tenant_modules (tenant_id, module_key, enabled) SELECT current_setting('app.tenant_id')::uuid, '${mod}', true ON CONFLICT (tenant_id, module_key) DO UPDATE SET enabled = true;`;
  }
  statement += on
    ? "INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, 'leave_requests' ON CONFLICT DO NOTHING;"
    : "DELETE FROM feature_flag_tenants WHERE flag_key = 'leave_requests' AND tenant_id = current_setting('app.tenant_id')::uuid;";
  sql(statement);
}

const cleanup = () =>
  sql(
    "DELETE FROM push_subscriptions WHERE tenant_id = current_setting('app.tenant_id')::uuid;" +
      // Children first (FKs do not cascade); the QA request goes by SQL.
      `DELETE FROM leave_notifications WHERE leave_request_id IN (SELECT id FROM student_leave_requests WHERE reason = '${REASON}');` +
      `DELETE FROM student_leave_requests WHERE tenant_id = current_setting('app.tenant_id')::uuid AND reason = '${REASON}';`,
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
  const endpoint = `https://fcm.googleapis.com/fcm/send/leave-${RUN}-${Math.random().toString(36).slice(2)}`;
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
  await expect(page).toHaveURL(/\/(parent|teacher|admin\/attendance)$/, { timeout: 30_000 });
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
  setLeaveOnly(true);
  cleanup();

  // The seeded parent's first enrolled child is the one under test.
  const children = (await call("GET", "/parent/children", "parent")) as {
    id: string; class_name: string | null; section_name: string | null;
  }[];
  const child = children.find((c) => c.class_name && c.section_name);
  expect(child, "seeded parent has an enrolled child").toBeTruthy();
  childId = child!.id;
});

test.afterAll(async () => {
  try {
    cleanup();
  } finally {
    setLeaveOnly(false);
    await api.dispose();
  }
});

test("leave-only parent: hint, Home/More card, turn on, hint gone, turn off", async ({ page, context }) => {
  // Leave pair opens the parent gate; the present-mute stays closed
  // (attendance alerts are off at this school).
  expect(await call("GET", "/parent/alerts", "parent")).toMatchObject({
    enabled: true, mute_available: false, phones: 0,
  });

  await fakePush(context);
  await signIn(page, "parent");

  // Where a parent who came for leave looks: one quiet line, no card.
  await page.goto(`/parent/attendance/leave?child=${childId}`);
  const hint = page.getByTestId("leave-alerts-hint");
  await expect(hint).toContainText(
    "The school's decision on a leave request reaches this phone only when phone alerts are on.",
  );
  await expect(hint.getByRole("link", { name: "Turn on alerts" })).toHaveAttribute(
    "href", "/parent/more#phone-alerts",
  );
  await noSideScroll(page);
  await shot(page, "01-parent-leave-hint-360");

  // Urdu RTL of the same hint.
  await context.addCookies([{ name: "fss_locale", value: "ur", url: page.url() }]);
  await page.goto(`/parent/attendance/leave?child=${childId}`);
  await expect(hint).toContainText("چھٹی کی درخواست پر اسکول کا فیصلہ اس فون پر صرف تب آتا ہے");
  await noSideScroll(page);
  await shot(page, "02-parent-leave-hint-360-urdu-rtl");
  await context.addCookies([{ name: "fss_locale", value: "en", url: page.url() }]);

  // Desktop with the hint still up, then the turn-on card on Home too,
  // at a leave-only school.
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/parent/attendance/leave?child=${childId}`);
  await expect(hint).toBeVisible();
  await noSideScroll(page);
  await shot(page, "03-parent-leave-hint-desktop");
  await page.goto("/parent");
  await expect(page.getByTestId("alerts-card")).toContainText("Alerts on this phone");
  await noSideScroll(page);
  await page.setViewportSize({ width: 360, height: 800 });

  await page.goto(`/parent/attendance/leave?child=${childId}`);
  await hint.getByRole("link", { name: "Turn on alerts" }).click();
  await expect(page).toHaveURL(/\/parent\/more/);
  const card = page.getByTestId("alerts-card");
  await expect(card).toContainText("Get school alerts on this phone even when the app is closed.");
  await expect(card).not.toContainText("present");
  await noSideScroll(page);
  await shot(page, "04-parent-more-leave-only-360");

  await card.getByRole("button", { name: "Turn on alerts" }).click();
  await expect(card).toContainText("Alerts are on for this phone.");
  expect(await call("GET", "/parent/alerts", "parent")).toMatchObject({ phones: 1 });

  // A phone is on now: the hint goes away (desktop too).
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/parent/attendance/leave?child=${childId}`);
  await expect(page.getByTestId("leave-alerts-hint")).toHaveCount(0);
  await noSideScroll(page);
  await shot(page, "05-parent-leave-desktop-hint-gone");

  // Turn off again: no phone left behind, and the hint returns.
  await page.goto("/parent/more");
  await page.setViewportSize({ width: 360, height: 800 });
  await card.getByRole("button", { name: "Turn off on this phone" }).click();
  expect(await call("GET", "/parent/alerts", "parent")).toMatchObject({ phones: 0 });
  await page.goto(`/parent/attendance/leave?child=${childId}`);
  await expect(page.getByTestId("leave-alerts-hint")).toBeVisible();
  await noSideScroll(page);
});

test("leave-only staff: teacher inbox hint, office decider without a staff record reaches the card", async ({ page, context }) => {
  expect(await call("GET", "/staff/alerts", "teacher")).toMatchObject({ enabled: true, phones: 0 });
  // The principal decides leave for the whole school and (seeded) has no
  // staff record: the subscribe surface and the card home must still work.
  expect(await call("GET", "/staff/alerts", "principal")).toMatchObject({ enabled: true, phones: 0 });

  await fakePush(context);
  await signIn(page, "teacher");
  await page.goto("/teacher/attendance/leave");
  const teacherHint = page.getByTestId("leave-alerts-hint");
  await expect(teacherHint).toContainText(
    "New leave requests reach this phone only when phone alerts are on.",
  );
  await expect(teacherHint.getByRole("link", { name: "Turn on alerts" })).toHaveAttribute(
    "href", "/teacher/my-profile#phone-alerts",
  );
  await noSideScroll(page);
  await shot(page, "06-teacher-leave-inbox-hint-360");

  await page.context().clearCookies();
  await signIn(page, "principal");
  await page.goto("/admin/attendance/leave");
  const hint = page.getByTestId("leave-alerts-hint");
  await expect(hint).toContainText(
    "New leave requests reach this phone only when phone alerts are on.",
  );
  await expect(hint.getByRole("link", { name: "Turn on alerts" })).toHaveAttribute(
    "href", "/admin/my-profile#phone-alerts",
  );
  await noSideScroll(page);
  await shot(page, "07-principal-leave-inbox-hint-360");
  await hint.getByRole("link", { name: "Turn on alerts" }).click();
  await expect(page).toHaveURL(/\/admin\/my-profile/);

  // No staff record, profile routes on: exactly one card, and it works.
  const card = page.getByTestId("staff-alerts-card");
  await expect(card).toHaveCount(1);
  await expect(card).toContainText("Alerts on this phone");
  await noSideScroll(page);
  await shot(page, "08-principal-my-profile-leave-only-360");
  await card.getByRole("button", { name: "Turn on alerts" }).click();
  await expect(card).toContainText("Alerts are on for this phone.");
  expect(await call("GET", "/staff/alerts", "principal")).toMatchObject({ phones: 1 });

  // A phone is on now: the inbox hint goes away (desktop too).
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/admin/attendance/leave");
  await expect(page.getByTestId("leave-alerts-hint")).toHaveCount(0);
  await noSideScroll(page);
  await shot(page, "09-principal-leave-inbox-desktop-hint-gone");

  // Turn off again: no phone left behind, and the hint returns.
  await page.goto("/admin/my-profile");
  await page.setViewportSize({ width: 360, height: 800 });
  await card.getByRole("button", { name: "Turn off on this phone" }).click();
  expect(await call("GET", "/staff/alerts", "principal")).toMatchObject({ phones: 0 });
  await page.goto("/admin/attendance/leave");
  await expect(page.getByTestId("leave-alerts-hint")).toBeVisible();
  await noSideScroll(page);
});

test("parent submits, deciders are queued; office decides, the guardian parent is queued", async ({ page }) => {
  const mine = await call("GET", `/parent/children/${childId}/leave-requests`, "parent");
  expect(mine.can_request, "parent may ask for leave now").toBe(true);
  const created = await call("POST", `/parent/children/${childId}/leave-requests`, "parent", {
    from_date: mine.earliest, to_date: mine.earliest, reason: REASON,
  });
  const requestId = created.id as string;
  expect(requestId).toBeTruthy();

  const requested = sql(
    "SELECT u.username FROM leave_notifications n JOIN users u ON u.id = n.recipient_user_id " +
      `WHERE n.leave_request_id = '${requestId}' AND n.kind = 'requested' ORDER BY u.username;`,
  );
  // Exactly who may decide: the office logins (all branches), never the
  // asking parent or the accountant.
  expect(requested).toContain("admin");
  expect(requested).toContain("principal");
  expect(requested).not.toContain("parent");
  expect(requested).not.toContain("accountant");

  const inbox = await call("GET", "/attendance/leave-requests?status=pending&page_size=50", "principal");
  const row = (inbox.items as { id: string; version: number }[]).find((r) => r.id === requestId);
  expect(row, "the request waits in the office inbox").toBeTruthy();
  const decided = await call("PUT", `/attendance/leave-requests/${requestId}/decision`, "principal", {
    decision: "approved", version: row!.version,
  });
  expect(decided.status).toBe("approved");

  const decision = sql(
    "SELECT u.username FROM leave_notifications n JOIN users u ON u.id = n.recipient_user_id " +
      `WHERE n.leave_request_id = '${requestId}' AND n.kind = 'decided' ORDER BY u.username;`,
  );
  expect(decision).toContain("parent");
  expect(decision).not.toContain("principal");
  expect(decision).not.toContain("admin");
  expect(decision).not.toContain("teacher");

  await signIn(page, "parent");
  await page.goto(`/parent/attendance/leave?child=${childId}`);
  await expect(page.getByText(REASON)).toBeVisible();
  await expect(page.getByTestId("leave-item").first()).toContainText("Approved");
  await noSideScroll(page);
  await shot(page, "10-parent-leave-approved-360");
});
