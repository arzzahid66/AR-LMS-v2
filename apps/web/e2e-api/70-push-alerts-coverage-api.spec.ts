import { execSync } from "node:child_process";
import { createECDH, randomBytes } from "node:crypto";
import { expect, test, type APIRequestContext, type BrowserContext, type Page } from "@playwright/test";

// Push alerts coverage: a chat-only school (no attendance alerts, no live
// classes) still lets a parent and a teacher turn phone alerts on — the
// card on parent More / teacher My profile, a quiet hint on both chat
// screens while no phone is registered, no attendance mute switch, and a
// turn-off-only card (never a stranded phone) once every feature goes
// off. Push manager is a stub in the page. Throwaway database only
// (QA_PSQL, as in 69-lms-live-classes-api.spec.ts).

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

const PAIRS = [
  ["attendance", "attendance_alerts"],
  ["lms", "lms_live_classes"],
  ["chat", "teacher_parent_chat"],
] as const;

/** Exactly these pairs on (portal always on); every other pair fully off. */
function setPairs(on: string[]) {
  let statement =
    "UPDATE feature_flags SET stage = 'pilot' WHERE key IN ('parent_portal','attendance_alerts','lms_live_classes','teacher_parent_chat') AND stage = 'off';" +
    "INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, 'parent_portal' ON CONFLICT DO NOTHING;";
  for (const [module, flag] of PAIRS) {
    statement += on.includes(module)
      ? `INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, '${flag}' ON CONFLICT DO NOTHING;` +
        `INSERT INTO tenant_modules (tenant_id, module_key, enabled) SELECT current_setting('app.tenant_id')::uuid, '${module}', true ON CONFLICT (tenant_id, module_key) DO UPDATE SET enabled = true;`
      : // Flag off, module on: the realistic chat-only school (attendance
        // module off would close the whole teacher area, chat included).
        `DELETE FROM feature_flag_tenants WHERE flag_key = '${flag}' AND tenant_id = current_setting('app.tenant_id')::uuid;` +
        `INSERT INTO tenant_modules (tenant_id, module_key, enabled) SELECT current_setting('app.tenant_id')::uuid, '${module}', true ON CONFLICT (tenant_id, module_key) DO UPDATE SET enabled = true;`;
  }
  // Fee challan push (76) pairs the fees module with parent_portal, which
  // is always on here, so "every feature off" must switch the module off.
  statement +=
    `INSERT INTO tenant_modules (tenant_id, module_key, enabled) SELECT current_setting('app.tenant_id')::uuid, 'fees', ${on.includes("fees")} ON CONFLICT (tenant_id, module_key) DO UPDATE SET enabled = ${on.includes("fees")};`;
  sql(statement);
}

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

/** A push manager that lives in this page (as in 39-attendance-alerts). */
async function fakePush(context: BrowserContext) {
  const endpoint = `https://fcm.googleapis.com/fcm/send/coverage-${RUN}-${Math.random().toString(36).slice(2)}`;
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
  await expect(page).toHaveURL(/\/(home|parent|teacher|admin\/attendance)$/, { timeout: 30_000 });
}

const noSideScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), page.url()).toBe(true);
const shot = async (page: Page, name: string) => {
  if (SHOTS) {
    await page.waitForLoadState("networkidle").catch(() => {});
    await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
  }
};

test.beforeAll(async ({ playwright }) => {
  api = await playwright.request.newContext();
  sql("UPDATE users SET must_change_password = false WHERE username = 'teacher' AND tenant_id = current_setting('app.tenant_id')::uuid;");
  // My profile (the card's home) exists only with the staff_profile flag.
  sql(
    "UPDATE feature_flags SET stage = 'pilot' WHERE key = 'staff_profile' AND stage = 'off';" +
      "INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, 'staff_profile' ON CONFLICT DO NOTHING;",
  );
});

test.afterAll(async () => {
  setPairs([]);
  await api.dispose();
});

test("chat-only parent: chat hint, More card without mute, turn on, then feature-off turn-off-only", async ({ page, context }) => {
  setPairs(["chat"]);
  const before = await status("/parent/alerts", "parent");
  expect(before).toMatchObject({ enabled: true, mute_available: false, phones: 0 });

  await fakePush(context);
  await signIn(page, "parent");

  // Where a parent who came for messages looks: one quiet line, no card.
  await page.goto("/parent/chat");
  const hint = page.getByTestId("chat-alerts-hint");
  await expect(hint).toContainText("New messages reach this phone only when phone alerts are on.");
  await noSideScroll(page);
  await shot(page, "01-parent-chat-hint-360");
  await hint.getByRole("link", { name: "Turn on alerts" }).click();
  await expect(page).toHaveURL(/\/parent\/more/);

  const card = page.getByTestId("alerts-card");
  await expect(card).toContainText("Alerts on this phone");
  await expect(card).toContainText("Get school alerts on this phone even when the app is closed.");
  // The "present" mute is attendance-only: absent at a chat-only school.
  await expect(card).not.toContainText("present");
  await noSideScroll(page);
  await shot(page, "02-parent-more-chat-only-360");

  await card.getByRole("button", { name: "Turn on alerts" }).click();
  await expect(card).toContainText("Alerts are on for this phone.");
  expect(await status("/parent/alerts", "parent")).toMatchObject({ phones: 1 });

  // A phone is on now: the chat hint goes away.
  await page.goto("/parent/chat");
  await expect(page.getByTestId("chat-alerts-hint")).toHaveCount(0);

  // Desktop + Urdu RTL of the same card.
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/parent/more");
  await expect(card).toContainText("Alerts are on for this phone.");
  await noSideScroll(page);
  await shot(page, "03-parent-more-desktop");
  await page.setViewportSize({ width: 360, height: 800 });
  await context.addCookies([{ name: "fss_locale", value: "ur", url: page.url() }]);
  await page.goto("/parent/more");
  await expect(card).toContainText("اس فون پر الرٹس");
  await noSideScroll(page);
  await shot(page, "04-parent-more-360-urdu-rtl");
  await context.addCookies([{ name: "fss_locale", value: "en", url: page.url() }]);

  // Every feature off: the phone is not stranded — turn-off-only on More.
  setPairs([]);
  expect(await status("/parent/alerts", "parent")).toMatchObject({ enabled: false, phones: 1 });
  await page.goto("/parent/more");
  await expect(card).toContainText("Phone alerts are not being sent right now.");
  await expect(card.getByRole("button", { name: "Turn on alerts" })).toHaveCount(0);
  await noSideScroll(page);
  await shot(page, "05-parent-more-feature-off-360");
  await card.getByRole("button", { name: "Turn off on this phone" }).click();
  await expect(card).toHaveCount(0);
  expect(await status("/parent/alerts", "parent")).toMatchObject({ phones: 0 });
});

test("chat-only teacher: inbox hint leads to the profile card, turn on, hint gone", async ({ page, context }) => {
  setPairs(["chat"]);
  expect(await status("/staff/alerts", "teacher")).toMatchObject({ enabled: true, phones: 0 });

  await fakePush(context);
  await signIn(page, "teacher");

  await page.goto("/teacher/chat");
  const hint = page.getByTestId("chat-alerts-hint");
  await expect(hint).toContainText("New messages reach this phone only when phone alerts are on.");
  await noSideScroll(page);
  await shot(page, "06-teacher-chat-hint-360");
  await hint.getByRole("link", { name: "Turn on alerts" }).click();
  await expect(page).toHaveURL(/\/teacher\/my-profile/);

  const card = page.getByTestId("staff-alerts-card");
  await expect(card).toContainText("Alerts on this phone");
  await noSideScroll(page);
  await shot(page, "07-teacher-profile-chat-only-360");
  await card.getByRole("button", { name: "Turn on alerts" }).click();
  await expect(card).toContainText("Alerts are on for this phone.");

  await page.goto("/teacher/chat");
  await expect(page.getByTestId("chat-alerts-hint")).toHaveCount(0);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/teacher/my-profile");
  await expect(card).toContainText("Alerts are on for this phone.");
  await noSideScroll(page);
  await shot(page, "08-teacher-profile-desktop");

  // Leave no phone behind for the next run.
  await card.getByRole("button", { name: "Turn off on this phone" }).click();
  expect(await status("/staff/alerts", "teacher")).toMatchObject({ phones: 0 });
});

/** The two switches that close the whole parent app (layout app-off card). */
function setStudents(on: boolean) {
  sql(
    `INSERT INTO tenant_modules (tenant_id, module_key, enabled) SELECT current_setting('app.tenant_id')::uuid, 'students', ${on} ON CONFLICT (tenant_id, module_key) DO UPDATE SET enabled = ${on};`,
  );
}
function setPortal(on: boolean) {
  sql(
    on
      ? "INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, 'parent_portal' ON CONFLICT DO NOTHING;"
      : "DELETE FROM feature_flag_tenants WHERE flag_key = 'parent_portal' AND tenant_id = current_setting('app.tenant_id')::uuid;",
  );
}

test("app-off parent: turn-off card on the off screen (students off, then portal off)", async ({ page, context }) => {
  // Attendance pair, so the mute switch exists on More and its absence on
  // the app-off screen is a real assertion, not a chat-only artefact.
  setPairs(["attendance"]);
  setStudents(true);
  setPortal(true);
  expect(await status("/parent/alerts", "parent")).toMatchObject({ enabled: true, mute_available: true, phones: 0 });

  await fakePush(context);
  await signIn(page, "parent");
  await page.goto("/parent/more");
  const card = page.getByTestId("alerts-card");
  await card.getByRole("button", { name: "Turn on alerts" }).click();
  await expect(card).toContainText("Alerts are on for this phone.");
  expect(await status("/parent/alerts", "parent")).toMatchObject({ phones: 1 });

  try {
    // Students module off: children 403, layout renders the app-off card and
    // More never renders. Status still says enabled (portal + pair on), yet
    // the off screen must offer turn-off only — no Turn on, no mute.
    setStudents(false);
    expect(await status("/parent/alerts", "parent")).toMatchObject({ enabled: true, phones: 1 });
    await page.goto("/parent/more");
    await expect(page.getByText("Your children cannot be shown")).toBeVisible();
    await expect(card).toContainText("This phone is still registered for phone alerts.");
    await expect(card.getByRole("button", { name: "Turn on alerts" })).toHaveCount(0);
    await expect(card).not.toContainText("present");
    await noSideScroll(page);
    await shot(page, "09-parent-app-off-students-360");
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/parent");
    await expect(card.getByRole("button", { name: "Turn off on this phone" })).toBeVisible();
    await noSideScroll(page);
    await shot(page, "10-parent-app-off-students-desktop");
    await page.setViewportSize({ width: 360, height: 800 });
    await context.addCookies([{ name: "fss_locale", value: "ur", url: page.url() }]);
    await page.goto("/parent");
    await expect(card).toContainText("یہ فون ابھی بھی فون الرٹس کے لیے رجسٹرڈ ہے۔");
    await noSideScroll(page);
    await shot(page, "11-parent-app-off-students-360-urdu-rtl");
    await context.addCookies([{ name: "fss_locale", value: "en", url: page.url() }]);

    // Portal off instead: same turn-off home on the other off card.
    setStudents(true);
    setPortal(false);
    expect(await status("/parent/alerts", "parent")).toMatchObject({ enabled: false, phones: 1 });
    await page.goto("/parent");
    await expect(page.getByText("Parent app is not available")).toBeVisible();
    await expect(card).toContainText("This phone is still registered for phone alerts.");
    await expect(card.getByRole("button", { name: "Turn on alerts" })).toHaveCount(0);
    await noSideScroll(page);
    await shot(page, "12-parent-app-off-portal-360");

    // Turn off from the off screen: row gone, card gone, off card stays.
    await card.getByRole("button", { name: "Turn off on this phone" }).click();
    await expect(card).toHaveCount(0);
    expect(await status("/parent/alerts", "parent")).toMatchObject({ phones: 0 });
    await page.goto("/parent");
    await expect(page.getByText("Parent app is not available")).toBeVisible();
    await expect(page.getByTestId("alerts-card")).toHaveCount(0);
    await shot(page, "13-parent-app-off-no-phone-360");
  } finally {
    setStudents(true);
    setPortal(true);
  }
});

/** The switch that closes the whole teacher area (layout guard). */
function setAttendanceModule(on: boolean) {
  sql(
    `INSERT INTO tenant_modules (tenant_id, module_key, enabled) SELECT current_setting('app.tenant_id')::uuid, 'attendance', ${on} ON CONFLICT (tenant_id, module_key) DO UPDATE SET enabled = ${on};`,
  );
}

test("app-off staff: turn-off card on the home the teacher guard redirects to (attendance module off)", async ({ page, context }) => {
  // Chat pair on: alerts stay enabled (and sending) even with the
  // attendance module off, so turn-off-only here is a real assertion.
  setPairs(["chat"]);
  setAttendanceModule(true);
  expect(await status("/staff/alerts", "teacher")).toMatchObject({ enabled: true, phones: 0 });

  await fakePush(context);
  await signIn(page, "teacher");
  await page.goto("/teacher/my-profile");
  const card = page.getByTestId("staff-alerts-card");
  await card.getByRole("button", { name: "Turn on alerts" }).click();
  await expect(card).toContainText("Alerts are on for this phone.");
  expect(await status("/staff/alerts", "teacher")).toMatchObject({ phones: 1 });

  // Teacher area open: /home carries no duplicate card (explicit alerts arrival stays there).
  await page.goto("/home?alerts=1");
  await expect(card).toHaveCount(0);

  try {
    // Attendance module off strips attendance.view: the teacher layout
    // guard closes the whole area (chat + My profile) and redirects to
    // /home. Status still says enabled (chat pair on), yet /home must
    // offer turn-off only — no Turn on.
    setAttendanceModule(false);
    expect(await status("/staff/alerts", "teacher")).toMatchObject({ enabled: true, phones: 1 });
    await page.goto("/teacher/chat");
    // Landing keeps a classroom teacher on /home while the teacher area
    // is closed, so this turn-off card is reachable (not /admin/students).
    await expect(page).toHaveURL(/\/home$/);
    await expect(card).toContainText("This phone is still registered for phone alerts.");
    await expect(card.getByRole("button", { name: "Turn on alerts" })).toHaveCount(0);
    await expect(card.getByRole("button", { name: "Turn off on this phone" })).toBeVisible();
    await noSideScroll(page);
    await shot(page, "01-staff-app-off-360");
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/home");
    await expect(card.getByRole("button", { name: "Turn off on this phone" })).toBeVisible();
    await noSideScroll(page);
    await shot(page, "02-staff-app-off-desktop");
    await page.setViewportSize({ width: 360, height: 800 });
    await context.addCookies([{ name: "fss_locale", value: "ur", url: page.url() }]);
    await page.goto("/home");
    await expect(card).toContainText("یہ فون ابھی بھی فون الرٹس کے لیے رجسٹرڈ ہے۔");
    await noSideScroll(page);
    await shot(page, "03-staff-app-off-360-urdu-rtl");
    await context.addCookies([{ name: "fss_locale", value: "en", url: page.url() }]);

    // Turn off from /home: row gone, card gone, still on /home.
    await page.goto("/home");
    await card.getByRole("button", { name: "Turn off on this phone" }).click();
    await expect(card).toHaveCount(0);
    expect(await status("/staff/alerts", "teacher")).toMatchObject({ phones: 0 });
    // No phone registered: nothing on /home even with the module still off.
    await page.goto("/home");
    await expect(page.getByTestId("staff-alerts-card")).toHaveCount(0);
    await shot(page, "04-staff-app-off-no-phone-360");
  } finally {
    setAttendanceModule(true);
  }
});

/** My profile exists only with this flag (+ students module). */
function setStaffProfile(on: boolean) {
  sql(
    on
      ? "INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, 'staff_profile' ON CONFLICT DO NOTHING;"
      : "DELETE FROM feature_flag_tenants WHERE flag_key = 'staff_profile' AND tenant_id = current_setting('app.tenant_id')::uuid;",
  );
}

test("profile-off staff: chat hint leads to the full /home card, turn on, feature-off turn-off-only", async ({ page, context }) => {
  // Chat pair + attendance module on: teacher area open, alerts enabled,
  // but staff_profile off 404s My profile — /home must be the card home.
  setPairs(["chat"]);
  setAttendanceModule(true);
  setStaffProfile(false);
  try {
    expect(await status("/staff/alerts", "teacher")).toMatchObject({ enabled: true, phones: 0 });
    await fakePush(context);
    await signIn(page, "teacher");

    await page.goto("/teacher/chat");
    // The profile dropdown must not offer My profile either: that route
    // 404s with the flag off (the /home card below is the alerts home).
    await page.locator('button[aria-haspopup="menu"]:visible').first().click();
    await expect(page.getByRole("menuitem", { name: "My profile" })).toHaveCount(0);
    await expect(page.getByRole("menuitem", { name: "Change password" })).toBeVisible();
    await page.keyboard.press("Escape").catch(() => {});
    await page.mouse.click(5, 5);
    const hint = page.getByTestId("chat-alerts-hint");
    await expect(hint.getByRole("link", { name: "Turn on alerts" })).toHaveAttribute("href", "/home?alerts=1#phone-alerts");
    await noSideScroll(page);
    await shot(page, "01-staff-profile-off-hint-360");
    await hint.getByRole("link", { name: "Turn on alerts" }).click();
    await expect(page).toHaveURL(/\/home/);

    const card = page.getByTestId("staff-alerts-card");
    await expect(card).toHaveCount(1);
    await expect(card).toContainText("Alerts on this phone");
    await noSideScroll(page);
    await shot(page, "02-staff-profile-off-home-360");
    await card.getByRole("button", { name: "Turn on alerts" }).click();
    await expect(card).toContainText("Alerts are on for this phone.");
    expect(await status("/staff/alerts", "teacher")).toMatchObject({ phones: 1 });

    await page.goto("/teacher/chat");
    await expect(page.getByTestId("chat-alerts-hint")).toHaveCount(0);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/home?alerts=1"); // explicit arrival: plain /home redirects to the landing
    await expect(card.getByRole("button", { name: "Turn off on this phone" })).toBeVisible();
    await noSideScroll(page);
    await shot(page, "03-staff-profile-off-home-desktop");
    await page.setViewportSize({ width: 360, height: 800 });
    await context.addCookies([{ name: "fss_locale", value: "ur", url: page.url() }]);
    await page.goto("/home?alerts=1"); // explicit arrival: plain /home redirects to the landing
    await expect(card).toContainText("اس فون پر الرٹس");
    await noSideScroll(page);
    await shot(page, "05-staff-profile-off-home-360-urdu-rtl");
    await context.addCookies([{ name: "fss_locale", value: "en", url: page.url() }]);

    // Every feature off: turn-off-only on /home, never stranded.
    setPairs([]);
    expect(await status("/staff/alerts", "teacher")).toMatchObject({ enabled: false, phones: 1 });
    await page.goto("/home?alerts=1"); // explicit arrival: plain /home redirects to the landing
    await expect(card).toContainText("Phone alerts are not being sent right now.");
    await expect(card.getByRole("button", { name: "Turn on alerts" })).toHaveCount(0);
    await noSideScroll(page);
    await shot(page, "04-staff-profile-off-feature-off-360");
    await card.getByRole("button", { name: "Turn off on this phone" }).click();
    await expect(card).toHaveCount(0);
    expect(await status("/staff/alerts", "teacher")).toMatchObject({ phones: 0 });
    // No phone + feature off: nothing on /home.
    await page.goto("/home?alerts=1"); // explicit arrival: plain /home redirects to the landing
    await expect(page.getByTestId("staff-alerts-card")).toHaveCount(0);
  } finally {
    setStaffProfile(true);
  }
});

test("home-only staff: My profile account page reachable, menu pages still bounce home", async ({ page, context }) => {
  // A staff login with no menu permission at all (role stripped) and the
  // chat pair on: its admin menu shrinks to Home alone, so the layout
  // guard used to bounce /admin/my-profile back to /home and the
  // phone-alerts turn-on was unreachable. Own-account pages are exempt;
  // menu pages keep bouncing, and a spoofed x-pathname changes nothing
  // (proxy overwrites it). staff_profile stays ON here: that flag (+ the
  // students module) is what makes the My profile route exist at all —
  // flag off is the profile-off journey above, where /home carries the
  // card and no My profile link is offered anywhere.
  setPairs(["chat"]);
  setAttendanceModule(true);
  setStudents(true);
  setStaffProfile(true);
  const perms = sql(
    "SELECT string_agg(rp.permission_key, ',') FROM role_permissions rp JOIN roles r ON r.id = rp.role_id " +
      "WHERE r.key = 'teacher' AND rp.tenant_id = current_setting('app.tenant_id')::uuid;",
  ).trim().split("\n").pop()!.trim();
  const announcementsWasOn = sql(
    "SELECT count(*) FROM feature_flag_tenants WHERE flag_key = 'announcements' AND tenant_id = current_setting('app.tenant_id')::uuid;",
  ).trim().split("\n").pop()!.trim() !== "0";
  sql(
    "DELETE FROM role_permissions WHERE tenant_id = current_setting('app.tenant_id')::uuid " +
      "AND role_id IN (SELECT id FROM roles WHERE key = 'teacher' AND tenant_id = current_setting('app.tenant_id')::uuid);" +
      "DELETE FROM feature_flag_tenants WHERE flag_key = 'announcements' AND tenant_id = current_setting('app.tenant_id')::uuid;",
  );
  try {
    expect(await status("/staff/alerts", "teacher")).toMatchObject({ enabled: true, phones: 0 });
    await fakePush(context);
    await signIn(page, "teacher");
    await page.goto("/home");
    await page.getByRole("link", { name: "My profile" }).click();
    await expect(page).toHaveURL(/\/admin\/my-profile/);
    await expect(page.getByRole("heading", { name: "My profile" })).toBeVisible();
    const card = page.getByTestId("staff-alerts-card");
    await expect(card).toContainText("Alerts on this phone");
    await noSideScroll(page);
    await shot(page, "17-home-only-my-profile-360");
    await card.getByRole("button", { name: "Turn on alerts" }).click();
    await expect(card).toContainText("Alerts are on for this phone.");
    expect(await status("/staff/alerts", "teacher")).toMatchObject({ phones: 1 });
    // Menu pages still bounce to /home — even with a spoofed x-pathname.
    await page.goto("/admin/students");
    await expect(page).toHaveURL(/\/home$/);
    await page.setExtraHTTPHeaders({ "x-pathname": "/admin/my-profile" });
    await page.goto("/admin/students");
    await expect(page).toHaveURL(/\/home$/);
    await page.setExtraHTTPHeaders({});
    // Turn off again from the account page.
    await page.goto("/admin/my-profile");
    await card.getByRole("button", { name: "Turn off on this phone" }).click();
    expect(await status("/staff/alerts", "teacher")).toMatchObject({ phones: 0 });
  } finally {
    const restore = perms
      ? perms.split(",").map((p) =>
          `INSERT INTO role_permissions (tenant_id, role_id, permission_key) SELECT current_setting('app.tenant_id')::uuid, id, '${p}' FROM roles WHERE key = 'teacher' AND tenant_id = current_setting('app.tenant_id')::uuid ON CONFLICT DO NOTHING;`,
        ).join("")
      : "";
    sql(restore + (announcementsWasOn
      ? "INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, 'announcements' ON CONFLICT DO NOTHING;"
      : ""));
    setStaffProfile(true);
  }
});

test("profile dropdown gating: admin + teacher, flag off hides My profile and typed URL 404s, flag on unchanged", async ({ page, context }) => {
  // QA journey for the dropdown gate: the profile-off test above covers the
  // teacher menu; this covers both areas, the typed/bookmarked URL, and the
  // profile-on (Fatima-like: flag + students module) dropdown unchanged.
  setPairs(["chat"]);
  setAttendanceModule(true);
  setStudents(true);
  setStaffProfile(false);
  const openDropdown = async () => {
    await page.locator('button[aria-haspopup="menu"]:visible').first().click();
  };
  try {
    // Teacher, flag off: no My profile menuitem, Change password stays,
    // typed my-profile URL is a real 404.
    await signIn(page, "teacher");
    await page.goto("/teacher/chat");
    await openDropdown();
    await expect(page.getByRole("menuitem", { name: "My profile" })).toHaveCount(0);
    await expect(page.getByRole("menuitem", { name: "Change password" })).toBeVisible();
    await noSideScroll(page);
    await shot(page, "qa-01-teacher-dropdown-profile-off-360");
    // Typed URL: the not-found page, never the profile (house convention,
    // specs 47/54: the streamed shell makes this a soft-404 HTTP 200).
    await page.goto("/teacher/my-profile");
    await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("heading", { name: "My profile" })).toHaveCount(0);
    await shot(page, "qa-07-teacher-typed-my-profile-off-360");

    // Admin, flag off: same dropdown, same typed-URL 404.
    await context.clearCookies();
    await signIn(page, "admin");
    await page.goto("/admin");
    await openDropdown();
    await expect(page.getByRole("menuitem", { name: "My profile" })).toHaveCount(0);
    await expect(page.getByRole("menuitem", { name: "Change password" })).toBeVisible();
    await noSideScroll(page);
    await shot(page, "qa-02-admin-dropdown-profile-off-360");
    await page.goto("/admin/my-profile");
    await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("heading", { name: "My profile" })).toHaveCount(0);
    await shot(page, "qa-08-admin-typed-my-profile-off-360");

    // Flag on (Fatima-like): admin dropdown offers My profile first again
    // and the page opens from it.
    setStaffProfile(true);
    await page.goto("/admin");
    await openDropdown();
    await expect(page.getByRole("menuitem", { name: "My profile" })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Change password" })).toBeVisible();
    await noSideScroll(page);
    await shot(page, "qa-03-admin-dropdown-profile-on-360");
    await page.getByRole("menuitem", { name: "My profile" }).click();
    await expect(page).toHaveURL(/\/admin\/my-profile/);
    await expect(page.getByRole("heading", { name: "My profile" })).toBeVisible();
    await noSideScroll(page);
    await shot(page, "qa-04-admin-my-profile-on-360");

    // Teacher, flag on: same, page opens from the dropdown.
    await context.clearCookies();
    await signIn(page, "teacher");
    await page.goto("/teacher/chat");
    await openDropdown();
    await expect(page.getByRole("menuitem", { name: "My profile" })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Change password" })).toBeVisible();
    await noSideScroll(page);
    await shot(page, "qa-05-teacher-dropdown-profile-on-360");
    await page.getByRole("menuitem", { name: "My profile" }).click();
    await expect(page).toHaveURL(/\/teacher\/my-profile/);
    await expect(page.getByRole("heading", { name: "My profile" })).toBeVisible();
    await noSideScroll(page);
    await shot(page, "qa-06-teacher-my-profile-on-360");
  } finally {
    setStaffProfile(true);
    setStudents(true);
    setAttendanceModule(true);
  }
});
