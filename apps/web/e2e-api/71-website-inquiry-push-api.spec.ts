import { execSync } from "node:child_process";
import { createECDH, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { expect, test, type APIRequestContext, type BrowserContext, type Page } from "@playwright/test";

// Office push on a new admission inquiry: at a website-only school (no
// attendance alerts, live classes or chat) the admin — who has no staff
// record — sees one quiet hint on the admission inbox while no phone is
// registered, follows it to the phone-alerts card on My profile, turns
// alerts on, and the hint goes away. A public inquiry then queues a
// push row for the admin login. Push manager is a stub in the page.
// Throwaway database only (QA_PSQL, as in 70-push-alerts-coverage).

const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PSQL = process.env.QA_PSQL ?? "";
const S = "al-noor";
const RUN = Date.now().toString(36);
const PHONE_DIGITS = `0300${String(Date.now()).slice(-7)}`;
const SHOTS = process.env.SHOTS_DIR;

test.skip(!PSQL, "needs a throwaway database (QA_PSQL set)");
test.use({ channel: "chromium" });
test.describe.configure({ mode: "serial", timeout: 180_000 });

let api: APIRequestContext;

const sql = (statement: string) =>
  execSync(`${PSQL} -v ON_ERROR_STOP=1 -tA`, {
    input: `SET app.user_id = '00000000-0000-0000-0000-000000000000';\nSELECT set_config('app.tenant_id', id::text, false) FROM tenants WHERE slug = '${S}';\n${statement}`,
  }).toString();
const lastLine = (out: string) => out.trim().split("\n").pop()?.trim() ?? "";

/** Website pair on; every other push pair off (website-only school). */
function setWebsiteOnly(on: boolean) {
  let statement =
    "UPDATE feature_flags SET stage = 'pilot' WHERE key IN ('school_website','staff_profile') AND stage = 'off';" +
    "INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, 'staff_profile' ON CONFLICT DO NOTHING;";
  for (const flag of ["attendance_alerts", "lms_live_classes", "teacher_parent_chat"]) {
    statement += `DELETE FROM feature_flag_tenants WHERE flag_key = '${flag}' AND tenant_id = current_setting('app.tenant_id')::uuid;`;
  }
  statement += on
    ? "INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, 'school_website' ON CONFLICT DO NOTHING;" +
      "INSERT INTO tenant_modules (tenant_id, module_key, enabled) SELECT current_setting('app.tenant_id')::uuid, 'website', true ON CONFLICT (tenant_id, module_key) DO UPDATE SET enabled = true;"
    : "DELETE FROM feature_flag_tenants WHERE flag_key = 'school_website' AND tenant_id = current_setting('app.tenant_id')::uuid;";
  sql(statement);
}

const cleanup = () =>
  sql(
    "DELETE FROM admission_inquiry_notifications WHERE tenant_id = current_setting('app.tenant_id')::uuid;" +
      `DELETE FROM admission_inquiries WHERE tenant_id = current_setting('app.tenant_id')::uuid AND parent_name LIKE 'QA Inquiry %';` +
      "DELETE FROM push_subscriptions WHERE tenant_id = current_setting('app.tenant_id')::uuid;",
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

async function staffStatus() {
  const res = await api.fetch(`${API}/api/v1/staff/alerts`, {
    headers: { "X-Tenant": S, Authorization: `Bearer ${await token("admin")}` },
  });
  expect(res.ok(), `staff alerts: ${res.status()}`).toBe(true);
  return res.json();
}

const fakeKeys = () => {
  const ec = createECDH("prime256v1");
  ec.generateKeys();
  return { p256dh: ec.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url") };
};

/** A push manager that lives in this page (as in 70-push-alerts-coverage). */
async function fakePush(context: BrowserContext) {
  const endpoint = `https://fcm.googleapis.com/fcm/send/inquiry-${RUN}-${Math.random().toString(36).slice(2)}`;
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
  sql("UPDATE users SET must_change_password = false WHERE tenant_id = current_setting('app.tenant_id')::uuid;");
  setWebsiteOnly(true);
  cleanup();
  // Admissions open, so the public form accepts an inquiry.
  const res = await api.fetch(`${API}/api/v1/website/settings`, {
    method: "PUT",
    data: { admissions_open: true },
    headers: { "X-Tenant": S, Authorization: `Bearer ${await token("admin")}` },
  });
  expect(res.ok(), `open admissions: ${res.status()}`).toBe(true);
});

test.afterAll(async () => {
  try {
    cleanup();
    sql("DELETE FROM school_website_settings WHERE tenant_id = current_setting('app.tenant_id')::uuid;");
  } finally {
    setWebsiteOnly(false);
    await api.dispose();
  }
});

test("website-only admin: inbox hint, My profile card, turn on, hint gone, inquiry queues", async ({ page, context }) => {
  expect(await staffStatus()).toMatchObject({ enabled: true, phones: 0 });

  await fakePush(context);
  await signIn(page, "admin");

  // Where the office looks: one quiet line on the inbox, no card.
  await page.goto("/admin/website");
  const hint = page.getByTestId("website-alerts-hint");
  await expect(hint).toContainText("New admission inquiries reach this phone only when phone alerts are on.");
  await noSideScroll(page);
  await shot(page, "01-inbox-hint-360");

  // Urdu RTL of the same hint.
  await context.addCookies([{ name: "fss_locale", value: "ur", url: page.url() }]);
  await page.goto("/admin/website");
  await expect(hint).toContainText("داخلے کی نئی درخواستیں");
  await noSideScroll(page);
  await shot(page, "02-inbox-hint-360-urdu-rtl");
  await context.addCookies([{ name: "fss_locale", value: "en", url: page.url() }]);
  await page.goto("/admin/website");

  // The card lives on My profile even though admin has no staff record.
  await hint.getByRole("link", { name: "Turn on alerts" }).click();
  await expect(page).toHaveURL(/\/admin\/my-profile/);
  const card = page.getByTestId("staff-alerts-card");
  await expect(card).toContainText("School alerts reach this phone even when the app is closed.");
  await noSideScroll(page);
  await shot(page, "03-my-profile-card-360");

  await card.getByRole("button", { name: "Turn on alerts" }).click();
  await expect(card).toContainText("Alerts are on for this phone.");
  expect(await staffStatus()).toMatchObject({ phones: 1 });

  // A phone is on now: the inbox hint goes away (desktop too).
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/admin/website");
  await expect(page.getByTestId("website-alerts-hint")).toHaveCount(0);
  await noSideScroll(page);
  await shot(page, "04-inbox-desktop-hint-gone");
  await page.goto("/admin/my-profile");
  await expect(card).toContainText("Alerts are on for this phone.");
  await noSideScroll(page);
  await shot(page, "05-my-profile-card-desktop");

  // A real public inquiry queues a push row for the admin login;
  // a honeypot submission queues nothing more.
  const submit = (data: Record<string, unknown>) =>
    api.fetch(`${API}/api/v1/website/public/inquiries`, {
      method: "POST",
      data,
      headers: { "X-Tenant": S },
    });
  const inquiry = {
    parent_name: `QA Inquiry ${RUN}`,
    phone: PHONE_DIGITS,
    child_class: "Grade 5",
    consent: true,
  };
  expect((await submit({ ...inquiry, website_url: "https://spam.example" })).status()).toBe(201);
  expect(
    lastLine(sql("SELECT count(*) FROM admission_inquiry_notifications WHERE tenant_id = current_setting('app.tenant_id')::uuid;")),
  ).toBe("0");
  expect((await submit(inquiry)).status()).toBe(201);
  const queued = lastLine(
    sql(
      "SELECT count(*) FROM admission_inquiry_notifications n JOIN users u ON u.id = n.recipient_user_id" +
        " WHERE n.tenant_id = current_setting('app.tenant_id')::uuid AND n.state = 'pending'" +
        " AND lower(u.username) = 'admin';",
    ),
  );
  expect(Number(queued)).toBeGreaterThanOrEqual(1);
});
