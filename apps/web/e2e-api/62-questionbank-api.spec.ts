import { execSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// Phase 3: question bank + paper maker (module questionbank + flag
// question_bank, pilot al-noor) at 360px: flag off = APIs 403, no links,
// routes 404; pilot on = principal writes an English/Urdu MCQ and a short
// question, sends both for approval, admin (never the author) approves the
// MCQ and sends the short one back with a note, principal edits + resends,
// admin approves; principal makes a paper, composes it from the approved
// questions only (section, marks override, reorder, live total), finalizes,
// prints the student paper (school branding, no correct answer, no model
// answer) and the separate staff answer key; accountant gets no access,
// parent has no route at all; flag off hides everything again.
// Turns the flag/module on/off on al-noor and creates QA questions/papers
// (all deleted afterwards): throwaway database only. QA_PSQL = a psql
// command, as in 59-namaz-tracker-api.spec.ts.

const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PSQL = process.env.QA_PSQL ?? "";
const SHOTS = process.env.SCREENSHOT_DIR ?? "";
const S = "al-noor";
const RUN = Date.now().toString(36);
const TOPIC = `QA Fractions ${RUN}`;
const MCQ = `What is half of 10? ${RUN}`;
const SHORT = `Explain a fraction in your own words. ${RUN}`;
const MODEL = `A fraction is part of a whole. ${RUN}`;
const MODEL2 = `A fraction shows equal parts of a whole, like 1/2. ${RUN}`;
const PAPER = `QA Maths Paper ${RUN}`;

test.skip(!PSQL, "needs a throwaway database (QA_PSQL set)");
test.describe.configure({ mode: "serial", timeout: 240_000 });

let api: APIRequestContext;
let admin = "";
let modulePrior: boolean | null = null;
let paperPath = "";

async function raw(method: string, path: string, data?: unknown, token = admin, school = S) {
  return api.fetch(`${API}/api/v1${path}`, {
    method,
    data,
    headers: { "X-Tenant": school, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
}
const token = async (username: string, password = PW, school = S) =>
  (await (await raw("POST", "/auth/login", { username, password }, "", school)).json()).access_token as string;
const sql = (statement: string) =>
  execSync(`${PSQL} -v ON_ERROR_STOP=1 -tA`, {
    input: `SET app.user_id = '00000000-0000-0000-0000-000000000000';\nSELECT set_config('app.tenant_id', id::text, false) FROM tenants WHERE slug = '${S}';\n${statement}`,
  }).toString();
const lastLine = (out: string) => out.trim().split("\n").pop()?.trim() ?? "";
const flag = (on: boolean) =>
  sql(
    on
      ? `UPDATE feature_flags SET stage = 'pilot' WHERE key = 'question_bank' AND stage = 'off';` +
          `INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, 'question_bank' ON CONFLICT DO NOTHING;` +
          `INSERT INTO tenant_modules (tenant_id, module_key, enabled) SELECT current_setting('app.tenant_id')::uuid, 'questionbank', true ON CONFLICT (tenant_id, module_key) DO UPDATE SET enabled = true;`
      : `DELETE FROM feature_flag_tenants WHERE flag_key = 'question_bank' AND tenant_id = current_setting('app.tenant_id')::uuid;`,
  );
const flagOff = () =>
  sql(`UPDATE feature_flags SET stage = 'off' WHERE key = 'question_bank' AND NOT EXISTS (SELECT 1 FROM feature_flag_tenants WHERE flag_key = 'question_bank');`);
const restoreModule = () => {
  if (modulePrior === null) sql(`DELETE FROM tenant_modules WHERE module_key = 'questionbank' AND tenant_id = current_setting('app.tenant_id')::uuid;`);
  else sql(`UPDATE tenant_modules SET enabled = ${modulePrior} WHERE module_key = 'questionbank' AND tenant_id = current_setting('app.tenant_id')::uuid;`);
};
const cleanup = () => {
  // Question-bank rows on the pilot school are this spec's QA rows (the
  // feature ships flag-off). Items/sections first (FKs do not cascade).
  sql(
    `DELETE FROM qb_paper_questions;` +
      `DELETE FROM qb_paper_sections;` +
      `DELETE FROM qb_papers;` +
      `DELETE FROM qb_questions;`,
  );
};

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}

test.beforeAll(async ({ playwright }) => {
  api = await playwright.request.newContext();
  admin = await token("admin");
  flag(false);
  flagOff();
  const prior = lastLine(sql(`SELECT enabled FROM tenant_modules WHERE module_key = 'questionbank';`));
  modulePrior = prior === "t" || prior === "true" ? true : prior === "f" || prior === "false" ? false : null;
  cleanup();
});

test.afterAll(async () => {
  try {
    cleanup();
  } finally {
    flag(false);
    flagOff();
    restoreModule();
    await api.dispose();
  }
});

async function signIn(page: Page, username: string, password = PW) {
  await page.context().clearCookies();
  await page.goto(`/login?school=${S}`);
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/(parent|admin\/(attendance|fees))$/, { timeout: 30_000 });
}
const noSideScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), page.url()).toBe(true);
const questionRow = (page: Page, text: string) => page.getByTestId("qb-question").filter({ hasText: text });

test("flag off: APIs 403, no links, question-bank routes 404, parent has no route", async ({ page }) => {
  flag(false);
  expect((await raw("GET", "/questionbank/questions")).status()).toBe(403);
  expect((await raw("GET", "/questionbank/papers")).status()).toBe(403);
  const parent = await token("parent");
  expect((await raw("GET", "/questionbank/questions", undefined, parent)).status()).toBe(403);

  await signIn(page, "principal");
  await page.goto("/home");
  await expect(page.getByRole("link", { name: "Question bank", exact: true })).toHaveCount(0);
  await page.goto("/admin/questionbank");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
  await page.goto("/teacher/questionbank");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });

  await signIn(page, "parent");
  await page.goto("/parent/questionbank");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
});

test("principal writes EN/UR MCQ + short question and sends both for approval", async ({ page }) => {
  flag(true);
  await signIn(page, "principal");
  await page.goto("/admin/questionbank");
  await expect(page.getByRole("heading", { name: "Question bank & paper maker" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("No questions match these filters yet.")).toBeVisible();
  await noSideScroll(page);

  // The add form is open while the bank is empty.
  const add = page.locator("details").filter({ hasText: "Add a question" });
  await add.getByLabel("Topic", { exact: true }).fill(TOPIC);
  await add.getByLabel("Question (English)").fill(MCQ);
  await add.getByLabel("Question (Urdu)").fill("دس کا آدھا کیا ہے؟");
  await add.getByLabel("Marks", { exact: true }).fill("2");
  await add.getByLabel("Option A (English)").fill("5");
  await add.getByLabel("Option A (Urdu)").fill("پانچ");
  await add.getByLabel("Option B (English)").fill("10");
  await add.getByLabel("Option B (Urdu)").fill("دس");
  await shot(page, "01-add-question-360");
  await add.getByRole("button", { name: "Save question" }).click();
  await expect(questionRow(page, MCQ)).toHaveCount(1, { timeout: 30_000 });
  await expect(questionRow(page, MCQ)).toContainText("Draft");
  await expect(questionRow(page, MCQ)).toContainText("Correct");
  await questionRow(page, MCQ).getByRole("button", { name: "Send for approval" }).click();
  await expect(questionRow(page, MCQ)).toContainText("Waiting for approval", { timeout: 30_000 });

  // A short-answer question with a model answer (staff-only marking guide).
  const add2 = page.locator("details").filter({ hasText: "Add a question" });
  if (!(await add2.getByLabel("Topic", { exact: true }).isVisible())) {
    await add2.locator("summary").click();
  }
  await add2.getByLabel("Topic", { exact: true }).fill(TOPIC);
  await add2.getByLabel("Question type").selectOption("short");
  await add2.getByLabel("Question (English)").fill(SHORT);
  await add2.getByLabel("Marks", { exact: true }).fill("5");
  await add2.getByLabel("Model answer (English)").fill(MODEL);
  await add2.getByRole("button", { name: "Save question" }).click();
  await expect(questionRow(page, SHORT)).toHaveCount(1, { timeout: 30_000 });
  await questionRow(page, SHORT).getByRole("button", { name: "Send for approval" }).click();
  await expect(questionRow(page, SHORT)).toContainText("Waiting for approval", { timeout: 30_000 });

  // The author sees no decide controls on own questions, even as approver.
  await page.goto("/admin/questionbank?view=review");
  await expect(questionRow(page, MCQ)).toContainText("another approver must decide", { timeout: 30_000 });
  await expect(questionRow(page, MCQ).getByRole("button", { name: "Approve", exact: true })).toHaveCount(0);
  await noSideScroll(page);
  await shot(page, "02-questions-360");
});

test("admin approves the MCQ, sends the short one back; principal edits and resends", async ({ page }) => {
  await signIn(page, "admin");
  await page.goto("/admin/questionbank?view=review");
  await expect(page.getByRole("heading", { name: "Question bank & paper maker" })).toBeVisible({ timeout: 30_000 });
  await expect(questionRow(page, MCQ)).toHaveCount(1);
  await expect(questionRow(page, SHORT)).toHaveCount(1);
  await shot(page, "03-review-queue-360");

  await questionRow(page, MCQ).getByRole("button", { name: "Approve", exact: true }).click();
  await expect(questionRow(page, MCQ)).toHaveCount(0, { timeout: 30_000 });

  const short = questionRow(page, SHORT);
  await short.getByRole("radio", { name: "Send back" }).click();
  await short.getByLabel(/Why is it being sent back/).fill("Give an example in the model answer.");
  await short.getByRole("button", { name: "Send back", exact: true }).click();
  await expect(questionRow(page, SHORT)).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByText("Nothing is waiting for approval right now.")).toBeVisible();

  // Filters: approved only shows the MCQ.
  await page.goto("/admin/questionbank?status=approved");
  await expect(questionRow(page, MCQ)).toHaveCount(1, { timeout: 30_000 });
  await expect(questionRow(page, SHORT)).toHaveCount(0);

  await signIn(page, "principal");
  await page.goto("/admin/questionbank?status=rejected");
  const sentBack = questionRow(page, SHORT);
  await expect(sentBack).toContainText("Give an example in the model answer.", { timeout: 30_000 });
  await sentBack.locator("summary").filter({ hasText: "Edit question" }).click();
  await sentBack.getByLabel("Model answer (English)").fill(MODEL2);
  await sentBack.getByRole("button", { name: "Save question" }).click();
  await expect(questionRow(page, SHORT)).toContainText(MODEL2, { timeout: 30_000 });
  await questionRow(page, SHORT).getByRole("button", { name: "Send for approval" }).click();
  await expect(questionRow(page, SHORT)).toHaveCount(0, { timeout: 30_000 });

  await signIn(page, "admin");
  await page.goto("/admin/questionbank?view=review");
  await questionRow(page, SHORT).getByRole("button", { name: "Approve", exact: true }).click();
  await expect(page.getByText("Nothing is waiting for approval right now.")).toBeVisible({ timeout: 30_000 });
});

test("principal makes a paper from approved questions, reorders, saves, finalizes", async ({ page }) => {
  await signIn(page, "principal");
  await page.goto("/admin/questionbank?view=papers");
  await expect(page.getByText("No papers match these filters yet.")).toBeVisible({ timeout: 30_000 });
  const add = page.locator("details").filter({ hasText: "Make a new paper" });
  await add.getByLabel("Paper title").fill(PAPER);
  await add.getByLabel(/Exam label/).fill("First term");
  await add.getByLabel(/Time allowed/).fill("60");
  await add.getByLabel("Instructions (English, optional)").fill("Attempt all questions.");
  await add.getByRole("button", { name: "Create paper and add questions" }).click();
  await expect(page).toHaveURL(/\/admin\/questionbank\/papers\/[0-9a-f-]+$/, { timeout: 30_000 });
  paperPath = new URL(page.url()).pathname;
  await expect(page.getByRole("heading", { name: PAPER })).toBeVisible();
  await noSideScroll(page);

  // Compose: one section, both approved questions, a marks override, reorder.
  await page.getByLabel("Section title (English)").fill("Section A");
  await page.getByLabel("Section title (Urdu)").fill("حصہ الف");
  const pickMcq = page.getByTestId("qb-pick-question").filter({ hasText: MCQ });
  const pickShort = page.getByTestId("qb-pick-question").filter({ hasText: SHORT });
  await expect(pickMcq).toHaveCount(1);
  await expect(pickShort).toHaveCount(1);
  // The picker never shows the correct option or the model answer.
  await expect(page.getByTestId("qb-pick-question").first()).not.toContainText("Correct");
  await expect(pickShort).not.toContainText(MODEL2);
  await pickMcq.getByRole("button", { name: "Add", exact: true }).click();
  await pickShort.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByTestId("qb-paper-question")).toHaveCount(2);
  await expect(page.getByText("Total marks: 7")).toBeVisible();

  const first = page.getByTestId("qb-paper-question").first();
  await first.getByLabel("Marks in this paper").fill("3");
  await expect(page.getByText("Total marks: 8")).toBeVisible();
  await page.getByTestId("qb-paper-question").nth(1).getByRole("button", { name: "Move question up" }).click();
  await expect(page.getByTestId("qb-paper-question").first()).toContainText(SHORT);
  await shot(page, "04-composer-360");
  await page.getByRole("button", { name: "Save sections and questions" }).click();
  await expect(page.getByText("Paper saved. Total marks now 8.")).toBeVisible({ timeout: 30_000 });

  await page.getByRole("button", { name: "Finalize paper" }).click();
  await expect(page.getByText("This paper is final and locked.")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Total marks: 8").first()).toBeVisible();
  await noSideScroll(page);
  await shot(page, "05-paper-final-360");
});

test("student print has branding and no answers; answer key is separate and staff-only", async ({ page }) => {
  await signIn(page, "principal");
  // Papers/answers are never cached: the page itself answers no-store.
  const printResponse = await page.goto(`${paperPath}/print`);
  expect(printResponse?.headers()["cache-control"] ?? "").toContain("no-store");
  const sheet = page.getByTestId("qb-print-sheet");
  await expect(sheet).toContainText("Al-Noor Public School", { timeout: 30_000 });
  await expect(sheet).toContainText(PAPER);
  await expect(sheet).toContainText("Section A");
  await expect(sheet).toContainText(MCQ);
  await expect(sheet).toContainText("دس کا آدھا کیا ہے؟");
  await expect(sheet).toContainText(SHORT);
  await expect(sheet).toContainText("Total marks: 8");
  await expect(sheet).not.toContainText("Correct");
  await expect(sheet).not.toContainText(MODEL2);
  await expect(sheet).not.toContainText("STAFF ONLY");
  await noSideScroll(page);
  await shot(page, "06-print-paper-360");

  const keyResponse = await page.goto(`${paperPath}/answer-key`);
  expect(keyResponse?.headers()["cache-control"] ?? "").toContain("no-store");
  const key = page.getByTestId("qb-answer-key");
  await expect(key).toContainText("STAFF ONLY — ANSWER KEY", { timeout: 30_000 });
  await expect(key).toContainText(MODEL2);
  await expect(key).toContainText("Total marks: 8");
  await noSideScroll(page);
  await shot(page, "07-answer-key-360");

  // Desktop pass on the questions list.
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/admin/questionbank?status=approved");
  await expect(questionRow(page, MCQ)).toHaveCount(1, { timeout: 30_000 });
  await noSideScroll(page);
  await shot(page, "08-questions-desktop");
});

test("accountant has no access; flag off hides everything again", async ({ page }) => {
  const accountant = await token("accountant");
  expect((await raw("GET", "/questionbank/questions", undefined, accountant)).status()).toBe(403);
  expect((await raw("GET", "/questionbank/papers", undefined, accountant)).status()).toBe(403);

  await signIn(page, "accountant");
  await page.goto("/admin/questionbank");
  await expect(page.getByText("No access")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("qb-question")).toHaveCount(0);

  flag(false);
  flagOff();
  await signIn(page, "principal");
  await page.goto("/admin/questionbank");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
  expect((await raw("GET", "/questionbank/questions")).status()).toBe(403);
});
