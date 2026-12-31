import { execSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// Phase 3: AI tutor v1 (module aitutor + flags ai_tutor and parent_portal,
// pilot al-noor) at 360px: flag off = APIs 403 and no pages; pilot on = a
// parent asks about her child's class and gets a cited answer from a
// published lesson, an honest not-in-material answer, and a medical
// safety redirect; the teacher sees aggregate usage only and switches
// the tutor off for the school (parent sees the plain off message), then
// back on; the accountant gets no access; the daily limit refuses in
// plain words; flag off hides everything again. Turns module/flags
// on/off on al-noor and creates QA rows (all deleted afterwards):
// throwaway database only. QA_PSQL = a psql command, as in spec 65.

const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PSQL = process.env.QA_PSQL ?? "";
const S = "al-noor";
const RUN = Date.now().toString(36);
const LESSON_TITLE = `QA Fractions tutor ${RUN}`;
const SHOTS =
  process.env.SCREENSHOT_DIR ??
  `${process.env.HOME}/workspace/AR-LMS-v2-screenshots/phase3-ai-tutor`;
const shot = async (page: Page, name: string) => {
  mkdirSync(SHOTS, { recursive: true });
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

test.skip(!PSQL, "needs a throwaway database (QA_PSQL set)");
test.describe.configure({ mode: "serial", timeout: 240_000 });

let api: APIRequestContext;
let admin = "";
let childId = "";
let classId = "";
let subjectId = "";
const priors = new Map<string, { module: boolean | null; stage: string; pilot: boolean }>();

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

const PAIRS = [
  { flag: "ai_tutor", module: "aitutor" },
  { flag: "parent_portal", module: null },
] as const;

function setPilot(on: boolean, only?: string) {
  for (const { flag, module } of PAIRS) {
    if (only && flag !== only) continue;
    if (on) {
      sql(
        `UPDATE feature_flags SET stage = 'pilot' WHERE key = '${flag}' AND stage = 'off';` +
          `INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, '${flag}' ON CONFLICT DO NOTHING;` +
          (module
            ? `INSERT INTO tenant_modules (tenant_id, module_key, enabled) SELECT current_setting('app.tenant_id')::uuid, '${module}', true ON CONFLICT (tenant_id, module_key) DO UPDATE SET enabled = true;`
            : ""),
      );
    } else {
      const prior = priors.get(flag) ?? { module: null, stage: "off", pilot: false };
      sql(`DELETE FROM feature_flag_tenants WHERE flag_key = '${flag}' AND tenant_id = current_setting('app.tenant_id')::uuid;`);
      if (prior.pilot)
        sql(`INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, '${flag}' ON CONFLICT DO NOTHING;`);
      sql(
        `UPDATE feature_flags SET stage = '${prior.stage}' WHERE key = '${flag}'` +
          (prior.stage === "off" ? ` AND NOT EXISTS (SELECT 1 FROM feature_flag_tenants WHERE flag_key = '${flag}')` : "") +
          `;`,
      );
      if (module) {
        if (prior.module === null)
          sql(`DELETE FROM tenant_modules WHERE module_key = '${module}' AND tenant_id = current_setting('app.tenant_id')::uuid;`);
        else
          sql(`UPDATE tenant_modules SET enabled = ${prior.module} WHERE module_key = '${module}' AND tenant_id = current_setting('app.tenant_id')::uuid;`);
      }
    }
  }
}

const cleanup = () => {
  sql(
    `DELETE FROM ai_tutor_usage WHERE tenant_id = current_setting('app.tenant_id')::uuid;` +
      `DELETE FROM ai_tutor_settings WHERE tenant_id = current_setting('app.tenant_id')::uuid;` +
      `DELETE FROM lms_lessons WHERE tenant_id = current_setting('app.tenant_id')::uuid AND title_en LIKE 'QA Fractions tutor %';`,
  );
};

test.beforeAll(async ({ playwright }) => {
  api = await playwright.request.newContext();
  admin = await token("admin");
  for (const { flag, module } of PAIRS) {
    const priorModule = module
      ? lastLine(sql(`SELECT enabled FROM tenant_modules WHERE module_key = '${module}';`))
      : "";
    priors.set(flag, {
      module: priorModule === "" ? null : priorModule === "t" || priorModule === "true",
      stage: lastLine(sql(`SELECT stage FROM feature_flags WHERE key = '${flag}';`)) || "off",
      pilot:
        lastLine(
          sql(`SELECT count(*) FROM feature_flag_tenants WHERE flag_key = '${flag}' AND tenant_id = current_setting('app.tenant_id')::uuid;`),
        ) !== "0",
    });
  }
  setPilot(false); // start from off, whatever a previous run left
  cleanup();
  sql(`UPDATE users SET must_change_password = false WHERE tenant_id = current_setting('app.tenant_id')::uuid AND username IN ('teacher', 'parent', 'principal', 'accountant');`);

  // The seeded parent's first child, her current class and a taught subject.
  const parent = await token("parent");
  setPilot(true, "parent_portal");
  const children = (await call("GET", "/parent/children", undefined, parent)) as { id: string }[];
  expect(children.length, "seeded parent has a child").toBeGreaterThan(0);
  childId = children[0].id;
  setPilot(false, "parent_portal");
  classId = lastLine(
    sql(
      `SELECT sec.class_id FROM enrollments e JOIN sections sec ON sec.id = e.section_id` +
        ` JOIN academic_sessions ses ON ses.id = e.session_id AND ses.is_current` +
        ` WHERE e.student_id = '${childId}' AND e.status = 'enrolled' LIMIT 1;`,
    ),
  );
  subjectId = lastLine(sql(`SELECT subject_id FROM class_subjects WHERE class_id = '${classId}' LIMIT 1;`));
  expect(classId && subjectId, "child class teaches a subject").toBeTruthy();
  // One published lesson of that class + subject (the tutor's material).
  sql(
    `INSERT INTO lms_lessons (class_id, subject_id, title_en, description_en, video_url, status, published_at, author_id)` +
      ` SELECT '${classId}', '${subjectId}', '${LESSON_TITLE}',` +
      ` 'A fraction is a part of a whole. Half of a roti is one fraction example.',` +
      ` 'https://example.com/fractions', 'published', now(), id FROM users WHERE tenant_id = current_setting('app.tenant_id')::uuid AND username = 'principal';`,
  );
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
  await expect(page).toHaveURL(/\/(parent|teacher|admin\/fees)$/, { timeout: 30_000 });
}
const noSideScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), page.url()).toBe(true);

test("flag off: APIs 403, no tutor pages", async ({ page }) => {
  setPilot(false);
  const parent = await token("parent");
  const teacher = await token("teacher");
  expect((await raw("POST", `/parent/children/${childId}/tutor/ask`, { question: "What is a fraction?" }, parent)).status()).toBe(403);
  expect((await raw("GET", "/aitutor/usage", undefined, teacher)).status()).toBe(403);
  expect((await raw("GET", "/aitutor/usage", undefined, "")).status()).toBe(401);

  await signIn(page, "parent");
  await page.goto("/parent/tutor");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
  await signIn(page, "teacher");
  await page.goto("/teacher/tutor");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
  await noSideScroll(page);
  await shot(page, "01-flag-off-360");
});

test("parent asks: cited answer, not-in-material, medical redirect", async ({ page }) => {
  setPilot(true);
  await signIn(page, "parent");
  const response = await page.goto("/parent/tutor");
  expect(response?.headers()["cache-control"] ?? "").toContain("no-store");
  await expect(page.getByRole("heading", { name: "AI tutor", exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/Answers are taken only from your child's class/)).toBeVisible();
  await expect(page.getByText(/never shows exam answers/)).toBeVisible();
  await expect(page.getByText(/Up to 20 questions per student per day/)).toBeVisible();
  await noSideScroll(page);
  await shot(page, "02-parent-ask-360");

  await page.getByLabel("Your question").fill("What is a fraction?");
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  const answer = page.getByTestId("tutor-answer");
  await expect(answer).toBeVisible({ timeout: 30_000 });
  await expect(answer).toContainText("part of a whole");
  await expect(page.getByTestId("tutor-citation").first()).toContainText(LESSON_TITLE);
  await expect(answer).toContainText("1 of 20 questions used today");
  await expect(page.getByLabel("Your question")).toHaveValue("");
  await noSideScroll(page);
  await shot(page, "03-parent-answer-360");

  await page.getByLabel("Your question").fill("What is gravity and force in space?");
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  await expect(page.getByTestId("tutor-answer")).toContainText("not in your school material", { timeout: 30_000 });
  await shot(page, "04-parent-not-found-360");

  await page.getByLabel("Your question").fill("Bukhar ki dawa batao");
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  await expect(page.getByTestId("tutor-answer")).toContainText("medical", { timeout: 30_000 });
  await expect(page.getByTestId("tutor-citation")).toHaveCount(0);
  await noSideScroll(page);
  await shot(page, "05-parent-blocked-360");
});

test("teacher sees aggregate usage and switches the tutor off and on", async ({ page }) => {
  await signIn(page, "teacher");
  const response = await page.goto("/teacher/tutor");
  expect(response?.headers()["cache-control"] ?? "").toContain("no-store");
  await expect(page.getByRole("heading", { name: "AI tutor", exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("tutor-usage")).toContainText("Questions today");
  await expect(page.getByTestId("tutor-usage")).toContainText("Cost: Rs 0");
  // Aggregate only: no child's question text anywhere on the screen.
  await expect(page.getByText("What is a fraction?")).toHaveCount(0);
  await expect(page.getByText("Bukhar ki dawa")).toHaveCount(0);
  await noSideScroll(page);
  await shot(page, "06-teacher-usage-360");

  await page.getByTestId("tutor-disable").click();
  await expect(page.getByText(/Turn the AI tutor off for your whole school/)).toBeVisible();
  await page.getByTestId("tutor-disable-confirm").click();
  await expect(page.getByTestId("tutor-settings")).toContainText("Off", { timeout: 30_000 });
  await shot(page, "07-teacher-off-360");

  await signIn(page, "parent");
  await page.goto("/parent/tutor");
  await expect(page.getByTestId("tutor-off")).toContainText("Switched off by your school", { timeout: 30_000 });
  await shot(page, "08-parent-off-360");

  await signIn(page, "teacher");
  await page.goto("/teacher/tutor");
  await page.getByTestId("tutor-enable").click();
  await expect(page.getByTestId("tutor-settings")).toContainText("On", { timeout: 30_000 });
});

test("accountant gets no access; daily limit; desktop; flag off hides again", async ({ page }) => {
  const accountant = await token("accountant");
  expect((await raw("GET", "/aitutor/usage", undefined, accountant)).status()).toBe(403);
  await signIn(page, "accountant");
  await page.goto("/admin/tutor");
  await expect(page.getByText("No access")).toBeVisible({ timeout: 30_000 });

  // Fill the student's daily quota on the ledger (3 asks used today).
  sql(
    `INSERT INTO ai_tutor_usage (asker_id, asker_kind, student_id, class_id, lang, outcome, source_kind, question_hash)` +
      ` SELECT id, 'parent', '${childId}', '${classId}', 'en', 'not_found', 'none', repeat('a', 64)` +
      ` FROM users, generate_series(1, 17) WHERE tenant_id = current_setting('app.tenant_id')::uuid AND username = 'parent';`,
  );
  await signIn(page, "parent");
  await page.goto("/parent/tutor");
  await page.getByLabel("Your question").fill("What is a fraction?");
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  await expect(page.getByText(/Daily question limit reached for today/)).toBeVisible({ timeout: 30_000 });
  await noSideScroll(page);
  await shot(page, "09-daily-limit-360");

  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page, "teacher");
  await page.goto("/teacher/tutor");
  await expect(page.getByRole("heading", { name: "AI tutor", exact: true })).toBeVisible({ timeout: 30_000 });
  await noSideScroll(page);
  await shot(page, "10-desktop-1280");
  await page.setViewportSize({ width: 360, height: 800 });

  setPilot(false, "ai_tutor");
  const teacher = await token("teacher");
  expect((await raw("GET", "/aitutor/usage", undefined, teacher)).status()).toBe(403);
  await page.goto("/teacher/tutor");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
});
