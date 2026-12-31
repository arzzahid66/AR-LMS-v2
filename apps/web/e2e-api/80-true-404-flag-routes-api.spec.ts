import { execSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";

// True 404 for typed flag-off URLs: the group layouts re-check the page's
// own flag predicate before the loading shell streams, so a typed or
// bookmarked flag-off URL answers HTTP 404 (not a soft-404 200 carrying
// the not-found screen), while flag-on and ungated routes stay 200,
// anonymous still redirects to /login (no flag oracle), the home-only
// /home bounce still wins for non-own routes, and a parent whose app is
// off still gets the off-card instead of a 404. Toggles flags/modules on
// al-noor and restores the prior state: throwaway database only
// (QA_PSQL, as in 79-contact-masking-api.spec.ts). Dummy data only.

const PW = "fss-dev-pass-2026";
const PSQL = process.env.QA_PSQL ?? "";
const SHOTS = process.env.SCREENSHOT_DIR ?? "";
const S = "al-noor";

test.skip(!PSQL, "needs a throwaway database (QA_PSQL set)");
test.describe.configure({ mode: "serial", timeout: 240_000 });

const sql = (statement: string) =>
  execSync(`${PSQL} -v ON_ERROR_STOP=1 -tA`, {
    input: `SET app.user_id = '00000000-0000-0000-0000-000000000000';\nSELECT set_config('app.tenant_id', id::text, false) FROM tenants WHERE slug = '${S}';\n${statement}`,
  }).toString();
const lastLine = (out: string) => out.trim().split("\n").pop()?.trim() ?? "";

// flag -> module pairs under test, plus the parent portal itself.
const PAIRS: [string, string][] = [
  ["staff_profile", "students"],
  ["namaz_tracker", "namaz"],
  ["teacher_parent_chat", "chat"],
  ["parent_portal", "students"],
];
const prior: Record<string, { stage: string; pilot: boolean; module: boolean | null }> = {};
let teacherMustChange = false;

function readPrior() {
  for (const [flag, mod] of PAIRS) {
    prior[flag] = {
      stage: lastLine(sql(`SELECT stage FROM feature_flags WHERE key = '${flag}';`)),
      pilot:
        lastLine(
          sql(
            `SELECT count(*) FROM feature_flag_tenants WHERE flag_key = '${flag}' AND tenant_id = current_setting('app.tenant_id')::uuid;`,
          ),
        ) !== "0",
      module: (() => {
        const v = lastLine(
          sql(
            `SELECT enabled FROM tenant_modules WHERE module_key = '${mod}' AND tenant_id = current_setting('app.tenant_id')::uuid;`,
          ),
        );
        return v === "" ? null : v === "t";
      })(),
    };
  }
  teacherMustChange =
    lastLine(sql("SELECT must_change_password FROM users WHERE lower(username) = 'teacher';")) === "t";
}

/** Exactly this flag+module state for one pair (stage pilot when on). */
function setPair(flag: string, mod: string, on: boolean) {
  if (on) {
    sql(
      `UPDATE feature_flags SET stage = 'pilot' WHERE key = '${flag}' AND stage = 'off';` +
        `INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, '${flag}' ON CONFLICT DO NOTHING;` +
        `INSERT INTO tenant_modules (tenant_id, module_key, enabled) SELECT current_setting('app.tenant_id')::uuid, '${mod}', true ON CONFLICT (tenant_id, module_key) DO UPDATE SET enabled = true;`,
    );
  } else {
    // Flag off, module on: the realistic switched-off feature (module off
    // can close a whole area, which is a different screen).
    sql(
      `DELETE FROM feature_flag_tenants WHERE flag_key = '${flag}' AND tenant_id = current_setting('app.tenant_id')::uuid;` +
        `INSERT INTO tenant_modules (tenant_id, module_key, enabled) SELECT current_setting('app.tenant_id')::uuid, '${mod}', true ON CONFLICT (tenant_id, module_key) DO UPDATE SET enabled = true;`,
    );
  }
}

function setFeatures(on: boolean) {
  for (const [flag, mod] of PAIRS.slice(0, 3)) setPair(flag, mod, on);
  setPair("parent_portal", "students", true);
}

function restore() {
  for (const [flag, mod] of PAIRS) {
    const p = prior[flag];
    if (!p) continue;
    sql(
      `DELETE FROM feature_flag_tenants WHERE flag_key = '${flag}' AND tenant_id = current_setting('app.tenant_id')::uuid;`,
    );
    if (p.pilot)
      sql(
        `INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, '${flag}' ON CONFLICT DO NOTHING;`,
      );
    sql(
      `UPDATE feature_flags SET stage = '${p.stage}' WHERE key = '${flag}'` +
        (p.stage === "off"
          ? ` AND NOT EXISTS (SELECT 1 FROM feature_flag_tenants WHERE flag_key = '${flag}')`
          : "") +
        ";",
    );
    if (p.module === null)
      sql(
        `DELETE FROM tenant_modules WHERE module_key = '${mod}' AND tenant_id = current_setting('app.tenant_id')::uuid;`,
      );
    else
      sql(
        `INSERT INTO tenant_modules (tenant_id, module_key, enabled) SELECT current_setting('app.tenant_id')::uuid, '${mod}', ${p.module} ON CONFLICT (tenant_id, module_key) DO UPDATE SET enabled = ${p.module};`,
      );
  }
  sql(`UPDATE users SET must_change_password = ${teacherMustChange} WHERE lower(username) = 'teacher';`);
}

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}

async function signIn(page: Page, username: string) {
  await page.context().clearCookies();
  await page.goto(`/login?school=${S}`);
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(PW);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/(home|parent|teacher|admin\/attendance)$/, { timeout: 30_000 });
}

const noSideScroll = async (page: Page) =>
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    page.url(),
  ).toBe(true);

/** Typed-URL navigation: assert the real HTTP status, not just the screen.
 * The status comes from a no-redirect request in the signed-in context
 * (page.goto can return null for a client-side transition); the goto then
 * renders the screen for the text/screenshot assertions. */
async function typedStatus(page: Page, path: string, status: number) {
  const res = await page.context().request.get(path, { maxRedirects: 0 });
  expect(res.status(), `${path} -> ${res.status()}`).toBe(status);
  await page.goto(path);
  return res;
}

test.beforeAll(() => {
  readPrior();
  // The seeded teacher must change password on first login; earlier specs
  // in a sequence clear it, a fresh seed does not. Restored afterwards.
  sql("UPDATE users SET must_change_password = false WHERE lower(username) = 'teacher';");
});
test.afterAll(() => restore());

test("flag off: typed admin/teacher/parent URLs answer a true 404", async ({ page }) => {
  setFeatures(false);
  await signIn(page, "admin");
  await typedStatus(page, "/admin/my-profile", 404);
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await noSideScroll(page);
  await shot(page, "qa-01-admin-my-profile-404-360");
  await typedStatus(page, "/admin/namaz", 404);
  await expect(page.getByText("not switched on for your school")).toBeVisible();

  await signIn(page, "teacher");
  await typedStatus(page, "/teacher/my-profile", 404);
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await typedStatus(page, "/teacher/namaz", 404);

  await signIn(page, "parent");
  await typedStatus(page, "/parent/chat", 404);
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await shot(page, "qa-02-parent-chat-404-360");
  await typedStatus(page, "/parent/namaz", 404);
});

test("flag on: the same typed URLs answer 200", async ({ page }) => {
  setFeatures(true);
  await signIn(page, "admin");
  await typedStatus(page, "/admin/my-profile", 200);
  await expect(page.getByRole("heading", { name: "My profile" })).toBeVisible();
  await typedStatus(page, "/admin/namaz", 200);

  await signIn(page, "teacher");
  await typedStatus(page, "/teacher/my-profile", 200);
  await expect(page.getByRole("heading", { name: "My profile" })).toBeVisible();
  await typedStatus(page, "/teacher/namaz", 200);

  await signIn(page, "parent");
  await typedStatus(page, "/parent/chat", 200);
  await typedStatus(page, "/parent/namaz", 200);
});

test("ungated and look-alike routes stay 200 with features off", async ({ page }) => {
  setFeatures(false);
  await signIn(page, "admin");
  await typedStatus(page, "/admin", 200);
  await typedStatus(page, "/admin/staff", 200);
  await noSideScroll(page);
  await shot(page, "qa-03-ungated-staff-360");
  await typedStatus(page, "/admin/staff/new", 200);
  // Look-alike prefix + unknown section: placeholder by design, no 404.
  await typedStatus(page, "/admin/chatroom", 200);

  await signIn(page, "teacher");
  await typedStatus(page, "/teacher", 200);

  await signIn(page, "parent");
  await typedStatus(page, "/parent", 200);
  await typedStatus(page, "/parent/fees", 200);
});

test("anonymous typed flag-off URL redirects to login, no flag oracle", async ({ page }) => {
  setFeatures(false);
  await page.context().clearCookies();
  // ?school= first 307s to the clean path (sets the school cookie); the
  // typed URL itself then 307s to /login — auth before any flag check.
  await page.request.get(`/admin/my-profile?school=${S}`, { maxRedirects: 0 });
  const res = await page.request.get(`/admin/my-profile`, { maxRedirects: 0 });
  expect(res.status()).toBe(307);
  expect(res.headers()["location"] ?? "").toContain("/login");
  const parentRes = await page.request.get(`/parent/chat`, { maxRedirects: 0 });
  expect(parentRes.status()).toBe(307);
  expect(parentRes.headers()["location"] ?? "").toContain("/login");
});

test("home-only ordering: non-own routes bounce home, own flag-off page 404s", async ({ page }) => {
  // Chat on + announcements off + teacher role stripped: the admin menu
  // shrinks to Home alone (the spec-70 home-only shape), staff_profile off.
  setFeatures(false);
  setPair("teacher_parent_chat", "chat", true);
  const perms = lastLine(
    sql(
      "SELECT string_agg(rp.permission_key, ',') FROM role_permissions rp JOIN roles r ON r.id = rp.role_id " +
        "WHERE r.key = 'teacher' AND rp.tenant_id = current_setting('app.tenant_id')::uuid;",
    ),
  );
  const announcementsWasOn =
    lastLine(
      sql(
        "SELECT count(*) FROM feature_flag_tenants WHERE flag_key = 'announcements' AND tenant_id = current_setting('app.tenant_id')::uuid;",
      ),
    ) !== "0";
  sql(
    "DELETE FROM role_permissions WHERE tenant_id = current_setting('app.tenant_id')::uuid " +
      "AND role_id IN (SELECT id FROM roles WHERE key = 'teacher' AND tenant_id = current_setting('app.tenant_id')::uuid);" +
      "DELETE FROM feature_flag_tenants WHERE flag_key = 'announcements' AND tenant_id = current_setting('app.tenant_id')::uuid;",
  );
  try {
    await signIn(page, "teacher");
    // Non-own flag-off route: the home-only bounce wins over the 404.
    await page.goto("/admin/namaz");
    await expect(page).toHaveURL(/\/home$/);
    await page.goto("/admin/students");
    await expect(page).toHaveURL(/\/home$/);
    // Own-account flag-off page: exempt from the bounce, true 404.
    await typedStatus(page, "/admin/my-profile", 404);
    await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
    await shot(page, "qa-04-home-only-own-404-360");
  } finally {
    const restorePerms = perms
      ? perms
          .split(",")
          .map(
            (p) =>
              `INSERT INTO role_permissions (tenant_id, role_id, permission_key) SELECT current_setting('app.tenant_id')::uuid, id, '${p}' FROM roles WHERE key = 'teacher' AND tenant_id = current_setting('app.tenant_id')::uuid ON CONFLICT DO NOTHING;`,
          )
          .join("")
      : "";
    sql(
      restorePerms +
        (announcementsWasOn
          ? "INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, 'announcements' ON CONFLICT DO NOTHING;"
          : ""),
    );
  }
});

test("parent app off: off-card answers 200 instead of a 404", async ({ page }) => {
  setFeatures(false);
  setPair("parent_portal", "students", false);
  try {
    await signIn(page, "parent");
    await typedStatus(page, "/parent/chat", 200);
    await expect(page.getByText("Parent app is not available")).toBeVisible();
    await noSideScroll(page);
    await shot(page, "qa-05-parent-off-card-360");
    await typedStatus(page, "/parent", 200);
    await expect(page.getByText("Parent app is not available")).toBeVisible();
  } finally {
    setPair("parent_portal", "students", true);
  }
});

test("desktop: flag-off 404 and a normal page, no overflow", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  setFeatures(false);
  await signIn(page, "admin");
  await typedStatus(page, "/admin/my-profile", 404);
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await noSideScroll(page);
  await shot(page, "qa-06-admin-my-profile-404-desktop");
  await typedStatus(page, "/admin/staff", 200);
  await noSideScroll(page);
  await shot(page, "qa-07-ungated-staff-desktop");
});
