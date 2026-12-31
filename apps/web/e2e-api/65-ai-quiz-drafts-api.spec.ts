import { execSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// Phase 3: AI quiz drafts (module questionbank + flags question_bank and
// ai_quiz_generator, pilot al-noor; LMS pilot too for the lesson source)
// at 360px: flags off = APIs 403 and no tab; pilot on = principal pastes
// lesson text, draft questions are made on the server with the source
// sentence shown, she edits one, accepts it into the bank as a normal
// draft question and rejects another; a published lesson works as the
// source too; thin text and the daily limit refuse in plain words; the
// seeded teacher generates only for her own class and sees only her own
// drafts; the accountant gets no access and a parent has no route; flag
// off hides the tab again. Turns modules/flags on/off on al-noor and
// creates QA rows (all deleted afterwards): throwaway database only.
// QA_PSQL = a psql command, as in 64-online-exams-api.spec.ts.

const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PSQL = process.env.QA_PSQL ?? "";
const S = "al-noor";
const RUN = Date.now().toString(36);
const TOPIC = `QA Plants ${RUN}`;
const LESSON_TOPIC = `QA Water ${RUN}`;
const TEACHER_TOPIC = `QA Teacher plants ${RUN}`;
const LESSON_TITLE = `QA Water cycle lesson ${RUN}`;
const SOURCE =
  "Photosynthesis is the process by which green plants make their own food. " +
  "Chlorophyll is the green pigment found inside the leaves of plants. " +
  "Sunlight provides the energy that plants need for photosynthesis to happen. " +
  "Carbon dioxide is a gas that plants take in from the surrounding air. " +
  "Oxygen is released into the air as a by-product of photosynthesis. " +
  "Glucose is the sugar that plants produce and store for later energy. " +
  "Water is absorbed by the roots and travels up through the stem. " +
  "The stomata are tiny openings on leaves that let gases move in and out.";
const LESSON_SOURCE =
  "Evaporation is the process by which water changes into water vapour. " +
  "Condensation is the cooling of water vapour into tiny liquid droplets. " +
  "Precipitation is water falling from clouds as rain snow or hail. " +
  "Collection is the gathering of water in rivers lakes and oceans. " +
  "The sun heats water in oceans lakes and rivers every day. " +
  "Clouds form when vapour cools high above the ground surface.";
const SHOTS =
  process.env.SCREENSHOT_DIR ??
  `${process.env.HOME}/workspace/AR-LMS-v2-ai-quiz/docs/handoffs/screenshots/phase3-ai-quiz-generator`;
const shot = async (page: Page, name: string) => {
  mkdirSync(SHOTS, { recursive: true });
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

test.skip(!PSQL, "needs a throwaway database (QA_PSQL set)");
test.describe.configure({ mode: "serial", timeout: 240_000 });

let api: APIRequestContext;
let admin = "";
let target = { classId: "", subjectId: "" };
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
  { flag: "ai_quiz_generator", module: null },
  { flag: "question_bank", module: "questionbank" },
  { flag: "lms_basics", module: "lms" },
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
    `DELETE FROM ai_quiz_drafts;` +
      `DELETE FROM ai_quiz_generations;` +
      `DELETE FROM qb_paper_questions;` +
      `DELETE FROM qb_paper_sections;` +
      `DELETE FROM qb_papers;` +
      `DELETE FROM qb_questions;` +
      `DELETE FROM lms_lessons;`,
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
  sql(`UPDATE users SET must_change_password = false WHERE tenant_id = current_setting('app.tenant_id')::uuid AND username IN ('principal', 'teacher', 'accountant', 'parent');`);

  const principal = await token("principal");
  const classes = (await call("GET", "/students/classes", undefined, principal)) as {
    id: string;
    name: string;
    subject_ids: string[];
  }[];
  const cls = classes.find((c) => c.subject_ids.length > 0);
  expect(cls, "a class teaches a subject").toBeTruthy();
  target = { classId: cls?.id as string, subjectId: cls?.subject_ids[0] as string };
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
const draftCards = (page: Page) => page.getByTestId("qb-ai-draft");

async function confirmMove(page: Page, scope: ReturnType<Page["locator"]>, label: string) {
  await scope.getByRole("button", { name: label, exact: true }).click();
  await scope.getByRole("button", { name: "Tap again to confirm", exact: true }).click();
}

test("flags off: APIs 403, no AI tab; question bank alone still hides it", async ({ page }) => {
  setPilot(false);
  const principal = await token("principal");
  const body = { class_id: target.classId, subject_id: target.subjectId, topic: TOPIC, source_text: SOURCE, count: 3 };
  expect((await raw("POST", "/questionbank/ai-drafts/generate", body, principal)).status()).toBe(403);
  expect((await raw("GET", "/questionbank/ai-drafts", undefined, principal)).status()).toBe(403);
  expect((await raw("GET", "/questionbank/ai-drafts/usage", undefined, principal)).status()).toBe(403);
  expect((await raw("GET", "/questionbank/ai-drafts", undefined, "")).status()).toBe(401);

  await signIn(page, "principal");
  await page.goto("/admin/questionbank?view=ai");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });

  // Question bank on, AI flag still off: bank opens, AI tab absent, and
  // asking for the AI view falls back to questions (nothing leaks).
  setPilot(true, "question_bank");
  await page.goto("/admin/questionbank?view=ai");
  await expect(page.getByRole("heading", { name: "Question bank & paper maker" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("link", { name: "AI quiz drafts", exact: true })).toHaveCount(0);
  await expect(page.getByText("Draft questions from your lesson")).toHaveCount(0);
  await noSideScroll(page);
  await shot(page, "01-flag-off-no-tab-360");
});

test("principal pastes lesson text, reviews drafts, edits, accepts and rejects", async ({ page }) => {
  setPilot(true);
  await signIn(page, "principal");
  const response = await page.goto("/admin/questionbank?view=ai");
  expect(response?.headers()["cache-control"] ?? "").toContain("no-store");
  await expect(page.getByText("Draft questions from your lesson")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("You: 0 of 10 times")).toBeVisible();
  await expect(page.getByText(/Daily limits \(they reset tomorrow\)/)).toBeVisible();
  await expect(page.getByText(/Nothing is approved automatically/)).toBeVisible();
  await noSideScroll(page);

  await page.getByLabel("Topic", { exact: true }).first().fill(TOPIC);
  await page.getByLabel("Lesson text", { exact: true }).fill(SOURCE);
  await expect(page.getByText(/of 20,000 characters \(at least 200 needed\)/)).toBeVisible();
  await page.getByLabel("How many draft questions?").fill("6");
  await shot(page, "02-generate-form-360");
  await page.getByRole("button", { name: "Make draft questions" }).click();
  await expect(page.getByText("6 draft questions made.")).toBeVisible({ timeout: 30_000 });
  await expect(draftCards(page)).toHaveCount(6);
  await expect(draftCards(page).first()).toContainText("Waiting for your review");
  await expect(draftCards(page).first()).toContainText("From your text:");
  await expect(page.getByText("You: 1 of 10 times")).toBeVisible();
  // The pasted text is cleared after success: it is never kept.
  await expect(page.getByLabel("Lesson text", { exact: true })).toHaveValue("");
  await noSideScroll(page);
  await shot(page, "03-drafts-review-360");

  // Edit the first draft's marks, then accept it into the bank.
  const first = draftCards(page).first();
  await first.locator("summary").filter({ hasText: "Edit draft" }).click();
  await first.getByLabel("Marks", { exact: true }).fill("2");
  await first.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByText("Saved.")).toBeVisible({ timeout: 30_000 });
  await confirmMove(page, first, "Accept into question bank");
  await expect(draftCards(page)).toHaveCount(5, { timeout: 30_000 });

  // It is in the bank as a normal DRAFT question (approver still decides).
  const principal = await token("principal");
  const questions = (await call("GET", "/questionbank/questions?mine=true&limit=50", undefined, principal)) as {
    topic: string;
    status: string;
    marks: number;
  }[];
  const accepted = questions.filter((q) => q.topic === TOPIC);
  expect(accepted).toHaveLength(1);
  expect(accepted[0].status).toBe("draft");
  expect(accepted[0].marks).toBe(2);

  await page.goto("/admin/questionbank?view=ai&astatus=accepted");
  await expect(draftCards(page)).toHaveCount(1);
  await expect(draftCards(page).first()).toContainText("Accepted into the bank");
  await shot(page, "04-accepted-360");

  // Reject another draft; it closes and cannot come back.
  await page.goto("/admin/questionbank?view=ai&astatus=draft");
  await expect(draftCards(page)).toHaveCount(5);
  await confirmMove(page, draftCards(page).first(), "Reject draft");
  await expect(draftCards(page)).toHaveCount(4, { timeout: 30_000 });
  await page.goto("/admin/questionbank?view=ai&astatus=rejected");
  await expect(draftCards(page)).toHaveCount(1);
  await expect(draftCards(page).first()).toContainText("Rejected by you");
  await noSideScroll(page);
});

test("a published lesson works as the source; thin text refuses plainly", async ({ page }) => {
  const principal = await token("principal");
  const lesson = (await call(
    "POST",
    "/lms/lessons",
    {
      class_id: target.classId,
      subject_id: target.subjectId,
      title_en: LESSON_TITLE,
      description_en: LESSON_SOURCE,
      video_url: "https://example.com/water-cycle",
    },
    principal,
  )) as { id: string };
  await call("POST", `/lms/lessons/${lesson.id}/publish`, undefined, principal);

  await signIn(page, "principal");
  await page.goto("/admin/questionbank?view=ai");
  await expect(page.getByText("Draft questions from your lesson")).toBeVisible({ timeout: 30_000 });
  // Thin pasted text: plain refusal, nothing made.
  await page.getByLabel("Topic", { exact: true }).first().fill(LESSON_TOPIC);
  await page.getByLabel("Lesson text", { exact: true }).fill("Water is wet.");
  await page.getByRole("button", { name: "Make draft questions" }).click();
  await expect(page.getByText(/at least 200 characters/)).toBeVisible({ timeout: 30_000 });

  await page.getByLabel("Pick a lesson").check();
  await page.getByLabel("Lesson", { exact: true }).selectOption({ label: LESSON_TITLE });
  await page.getByLabel("How many draft questions?").fill("3");
  await shot(page, "05-lesson-source-360");
  await page.getByRole("button", { name: "Make draft questions" }).click();
  await expect(page.getByText(/draft questions made\./)).toBeVisible({ timeout: 30_000 });
  await expect(draftCards(page).filter({ hasText: LESSON_TOPIC }).first()).toBeVisible();
  await noSideScroll(page);
  await shot(page, "06-lesson-drafts-360");
});

test("teacher generates only for her class and sees only her own drafts", async ({ page }) => {
  await signIn(page, "teacher");
  await page.goto("/teacher/questionbank?view=ai");
  await expect(page.getByText("Draft questions from your lesson")).toBeVisible({ timeout: 30_000 });
  // Her write picker is narrowed to her own class(es) only.
  const classOptions = await page.getByLabel("Class", { exact: true }).locator("option").allTextContents();
  expect(classOptions.length).toBeGreaterThanOrEqual(1);
  expect(classOptions.join(" ")).not.toContain("Grade 6");
  await expect(draftCards(page).filter({ hasText: TOPIC })).toHaveCount(0);
  await page.getByLabel("Topic", { exact: true }).first().fill(TEACHER_TOPIC);
  await page.getByLabel("Lesson text", { exact: true }).fill(SOURCE);
  await page.getByLabel("How many draft questions?").fill("3");
  await page.getByRole("button", { name: "Make draft questions" }).click();
  await expect(page.getByText(/draft questions made\./)).toBeVisible({ timeout: 30_000 });
  await expect(draftCards(page).filter({ hasText: TEACHER_TOPIC }).first()).toBeVisible();
  await noSideScroll(page);
  await shot(page, "07-teacher-360");
});

test("accountant gets no access, parent has no route", async ({ page }) => {
  const accountant = await token("accountant");
  expect((await raw("GET", "/questionbank/ai-drafts", undefined, accountant)).status()).toBe(403);
  await signIn(page, "accountant");
  await page.goto("/admin/questionbank?view=ai");
  await expect(page.getByText("No access")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Draft questions from your lesson")).toHaveCount(0);

  await signIn(page, "parent");
  await page.goto("/parent/questionbank?view=ai");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
});

test("daily limit refuses in plain words; desktop; flag off hides the tab again", async ({ page }) => {
  // Fill the principal's daily quota on the ledger (she used 2 today).
  sql(
    `INSERT INTO ai_quiz_generations (class_id, subject_id, topic, source_kind, source_hash, requested_count, generated_count, author_id)` +
      ` SELECT '${target.classId}', '${target.subjectId}', 'QA limit fill', 'text', repeat('d', 64), 1, 1, id FROM users, generate_series(1, 8) WHERE tenant_id = current_setting('app.tenant_id')::uuid AND username = 'principal';`,
  );
  await signIn(page, "principal");
  await page.goto("/admin/questionbank?view=ai");
  await expect(page.getByText(/Today's limit is finished/)).toBeVisible({ timeout: 30_000 });
  await page.getByLabel("Topic", { exact: true }).first().fill(TOPIC);
  await page.getByLabel("Lesson text", { exact: true }).fill(SOURCE);
  await page.getByRole("button", { name: "Make draft questions" }).click();
  await expect(page.getByText(/Today's draft-question limit is finished/)).toBeVisible({ timeout: 30_000 });
  await noSideScroll(page);
  await shot(page, "08-daily-limit-360");

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/admin/questionbank?view=ai&astatus=all");
  await expect(page.getByText("Draft questions from your lesson")).toBeVisible({ timeout: 30_000 });
  await noSideScroll(page);
  await shot(page, "09-desktop-1280");
  await page.setViewportSize({ width: 360, height: 800 });

  setPilot(false, "ai_quiz_generator");
  const principal = await token("principal");
  expect((await raw("GET", "/questionbank/ai-drafts", undefined, principal)).status()).toBe(403);
  await page.goto("/admin/questionbank?view=ai");
  await expect(page.getByRole("link", { name: "AI quiz drafts", exact: true })).toHaveCount(0);
  await expect(page.getByText("Draft questions from your lesson")).toHaveCount(0);
});
