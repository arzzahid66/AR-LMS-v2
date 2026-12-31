import { execSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// Phase 3: online exams/quiz (module onlineexams + flag online_exams, pilot
// al-noor; question bank pilot too, to author approved questions) at 360px:
// flag off = APIs 403, no links, routes 404; pilot on = principal builds a
// draft quiz from approved MCQ/true-false questions only (draft/short bank
// questions are not offered, no answer key on the builder page), the parent
// cannot see the draft, publish shows it, the parent starts the child's one
// attempt (warning first), countdown runs, answers save as tapped and
// survive a reload, submit auto-marks to a score-only result, a second
// attempt is impossible, staff results show the score, unpublish is refused
// plainly and close ends it; an expired attempt auto-marks saved answers;
// the seeded teacher builds her own draft from her assigned class; the
// accountant gets no access; flag off hides everything again.
// Turns modules/flags on/off on al-noor and creates QA rows (all deleted
// afterwards): throwaway database only. QA_PSQL = a psql command, as in
// 63-lms-lessons-api.spec.ts.

const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PSQL = process.env.QA_PSQL ?? "";
const S = "al-noor";
const RUN = Date.now().toString(36);
const QUIZ = `QA Fractions quiz ${RUN}`;
const QUIZ_UR = "کسریں کا کوئز";
const MCQ = `What is half of 10? ${RUN}`;
const TF = `Half of 10 is 5. ${RUN}`;
const DRAFT_Q = `Draft question never offered ${RUN}`;
const SHORT_Q = `Explain a fraction. ${RUN}`;
const TEACHER_QUIZ = `QA Teacher quiz ${RUN}`;
const SHOTS =
  process.env.SCREENSHOT_DIR ??
  `${process.env.HOME}/workspace/AR-LMS-v2-online-exams/docs/handoffs/screenshots/phase3-online-exams`;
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
let childName = "";
let target = { classId: "", subjectId: "", subjectName: "" };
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
  { flag: "online_exams", module: "onlineexams" },
  { flag: "question_bank", module: "questionbank" },
] as const;

function setPilot(on: boolean) {
  for (const { flag, module } of PAIRS) {
    if (on) {
      sql(
        `UPDATE feature_flags SET stage = 'pilot' WHERE key = '${flag}' AND stage = 'off';` +
          `INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, '${flag}' ON CONFLICT DO NOTHING;` +
          `INSERT INTO tenant_modules (tenant_id, module_key, enabled) SELECT current_setting('app.tenant_id')::uuid, '${module}', true ON CONFLICT (tenant_id, module_key) DO UPDATE SET enabled = true;`,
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
      if (prior.module === null)
        sql(`DELETE FROM tenant_modules WHERE module_key = '${module}' AND tenant_id = current_setting('app.tenant_id')::uuid;`);
      else
        sql(`UPDATE tenant_modules SET enabled = ${prior.module} WHERE module_key = '${module}' AND tenant_id = current_setting('app.tenant_id')::uuid;`);
    }
  }
}

const cleanup = () => {
  sql(
    `DELETE FROM online_quiz_answers;` +
      `DELETE FROM online_quiz_attempts;` +
      `DELETE FROM online_quiz_questions;` +
      `DELETE FROM online_quizzes;` +
      `DELETE FROM qb_questions;` +
      `UPDATE users SET must_change_password = true WHERE username = 'teacher';`,
  );
};

/** One bank question by the principal, approved by the admin (never the author). */
async function approvedQuestion(
  principal: string,
  body: Record<string, unknown>,
  approve = true,
): Promise<string> {
  const created = (await call("POST", "/questionbank/questions", body, principal)) as { id: string };
  if (approve) {
    await call("POST", `/questionbank/questions/${created.id}/submit`, undefined, principal);
    await call("POST", `/questionbank/questions/${created.id}/approve`, { note: "QA" }, admin);
  }
  return created.id;
}

test.beforeAll(async ({ playwright }) => {
  api = await playwright.request.newContext();
  admin = await token("admin");
  for (const { flag, module } of PAIRS) {
    const priorModule = lastLine(sql(`SELECT enabled FROM tenant_modules WHERE module_key = '${module}';`));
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

  const parent = await token("parent");
  const children = (await call("GET", "/parent/children", undefined, parent)) as {
    id: string;
    first_name: string;
    last_name: string | null;
    class_name: string | null;
  }[];
  expect(children.length, "seeded parent has a child").toBeGreaterThanOrEqual(1);
  childId = children[0].id;
  childName = [children[0].first_name, children[0].last_name].filter(Boolean).join(" ");
  expect(children[0].class_name, "child is enrolled in a class").toBeTruthy();

  const principal = await token("principal");
  const classes = (await call("GET", "/students/classes", undefined, principal)) as {
    id: string;
    name: string;
    subject_ids: string[];
  }[];
  const cls = classes.find((c) => c.name === children[0].class_name && c.subject_ids.length > 0);
  expect(cls, "child's class teaches a subject").toBeTruthy();
  const subjects = (await call("GET", "/students/subjects", undefined, principal)) as {
    id: string;
    name: string;
  }[];
  target = {
    classId: cls?.id as string,
    subjectId: cls?.subject_ids[0] as string,
    subjectName: subjects.find((s) => s.id === cls?.subject_ids[0])?.name ?? "",
  };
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

async function confirmMove(page: Page, label: string) {
  await page.getByRole("button", { name: label, exact: true }).click();
  await page.getByRole("button", { name: "Tap again to confirm", exact: true }).click();
}

test("flag off: APIs 403, no links, quiz routes 404", async ({ page }) => {
  setPilot(false);
  const principal = await token("principal");
  expect((await raw("GET", "/onlineexams/quizzes", undefined, principal)).status()).toBe(403);
  const parent = await token("parent");
  expect((await raw("GET", `/parent/children/${childId}/online-quizzes`, undefined, parent)).status()).toBe(403);
  expect((await raw("GET", "/onlineexams/quizzes", undefined, "")).status()).toBe(401);

  await signIn(page, "principal");
  await page.goto("/home");
  await expect(page.getByRole("link", { name: "Online quizzes", exact: true })).toHaveCount(0);
  await page.goto("/admin/quizzes");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
  await page.goto("/teacher/quizzes");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });

  await signIn(page, "parent");
  await page.goto("/parent/quizzes");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
});

test("principal builds from approved questions, parent attempts once, auto-marked", async ({ page }) => {
  setPilot(true);
  const principal = await token("principal");
  const base = {
    class_id: target.classId,
    subject_id: target.subjectId,
    topic: `QA Fractions ${RUN}`,
    difficulty: "easy",
  };
  await approvedQuestion(principal, {
    ...base, qtype: "mcq", marks: 2, text_en: MCQ, text_ur: null,
    options: [
      { key: "A", text_en: "3", text_ur: null },
      { key: "B", text_en: "5", text_ur: null },
    ],
    correct_option: "B", model_answer_en: null, model_answer_ur: null,
  });
  await approvedQuestion(principal, {
    ...base, qtype: "true_false", marks: 1, text_en: TF, text_ur: null,
    options: [], correct_option: "true", model_answer_en: null, model_answer_ur: null,
  });
  // Approved short + unapproved MCQ must never be offered by the builder.
  await approvedQuestion(principal, {
    ...base, qtype: "short", marks: 5, text_en: SHORT_Q, text_ur: null,
    options: [], correct_option: null, model_answer_en: "Part of a whole.", model_answer_ur: null,
  });
  await approvedQuestion(principal, {
    ...base, qtype: "mcq", marks: 2, text_en: DRAFT_Q, text_ur: null,
    options: [
      { key: "A", text_en: "1", text_ur: null },
      { key: "B", text_en: "2", text_ur: null },
    ],
    correct_option: "A", model_answer_en: null, model_answer_ur: null,
  }, false);

  const url = `/admin/quizzes?class=${target.classId}&subject=${target.subjectId}`;
  await signIn(page, "principal");
  const officePage = await page.goto(url);
  expect(officePage?.headers()["cache-control"]).toContain("no-store");
  expect((await raw("GET", "/onlineexams/quizzes", undefined, principal)).headers()["cache-control"]).toBe("no-store");
  await page.getByRole("button", { name: "Open menu" }).click();
  await expect(page.getByRole("link", { name: "Online quizzes", exact: true }).first()).toBeVisible({ timeout: 30_000 });
  await shot(page, "01-sidebar-quizzes-360");
  await page.getByRole("link", { name: "Online quizzes", exact: true }).first().click();
  await expect(page.getByRole("heading", { name: "Online quizzes", exact: true })).toBeVisible({ timeout: 30_000 });
  await page.goto(url);
  await noSideScroll(page);

  const add = page.locator("details").filter({ hasText: "Build a quiz" });
  if (!(await add.evaluate((el) => (el as HTMLDetailsElement).open))) {
    await add.locator("summary").click();
  }
  await expect(add.getByText(MCQ)).toBeVisible();
  await expect(add.getByText(TF)).toBeVisible();
  await expect(add.getByText(DRAFT_Q)).toHaveCount(0);
  await expect(add.getByText(SHORT_Q)).toHaveCount(0);
  // The builder page never carries the answer key.
  expect(await page.content()).not.toContain("correct_option");
  await add.getByLabel("Title (English)", { exact: true }).fill(QUIZ);
  await add.getByLabel("Title (Urdu)", { exact: true }).fill(QUIZ_UR);
  await add.getByLabel("Time limit (minutes)", { exact: true }).fill("15");
  await add.locator("label").filter({ hasText: MCQ }).locator('input[type="checkbox"]').check();
  await add.locator("label").filter({ hasText: TF }).locator('input[type="checkbox"]').check();
  await expect(add.getByText("2 questions picked · 3 marks")).toBeVisible();
  await shot(page, "02-office-build-quiz-360");
  await add.getByRole("button", { name: "Save quiz", exact: true }).click();
  const row = page.getByTestId("oe-quiz").filter({ hasText: QUIZ });
  await expect(row).toHaveCount(1, { timeout: 30_000 });
  await expect(row).toContainText("Draft");
  await expect(row).toContainText(QUIZ_UR);
  await noSideScroll(page);
  await shot(page, "03-office-quizzes-360");

  // A draft never reaches the parent.
  await signIn(page, "parent");
  await page.goto(`/parent/quizzes?child=${childId}`);
  await expect(page.getByRole("heading", { name: "Online quizzes", exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(QUIZ)).toHaveCount(0);
  await expect(page.getByText("No quizzes have been published for this child's class yet.")).toBeVisible();

  // Publish from the quiz page: questions shown answer-free.
  await signIn(page, "principal");
  await page.goto(url);
  await row.getByRole("link", { name: "Open quiz", exact: true }).click();
  await expect(page.getByTestId("oe-question")).toHaveCount(2, { timeout: 30_000 });
  expect(await page.content()).not.toContain("correct_option");
  await confirmMove(page, "Publish");
  await expect(page.getByText("Published", { exact: true }).first()).toBeVisible({ timeout: 30_000 });
  await noSideScroll(page);
  await shot(page, "04-office-quiz-detail-360");

  // Parent: list -> start warning -> attempt with countdown.
  await signIn(page, "parent");
  const parentPage = await page.goto(`/parent/quizzes?child=${childId}`);
  expect(parentPage?.headers()["cache-control"]).toContain("no-store");
  const parentRow = page.getByTestId("parent-quiz").filter({ hasText: QUIZ });
  await expect(parentRow).toHaveCount(1, { timeout: 30_000 });
  await expect(parentRow).toContainText("Open now");
  await expect(parentRow).toContainText("Not started");
  await noSideScroll(page);
  await shot(page, "05-parent-quizzes-360");
  await parentRow.getByRole("link", { name: "Start quiz", exact: true }).click();
  await expect(page.getByText("One attempt only.")).toBeVisible({ timeout: 30_000 });
  await shot(page, "06-parent-start-warning-360");
  await confirmMove(page, "Start now");
  await expect(page.getByTestId("oe-attempt-question")).toHaveCount(2, { timeout: 30_000 });
  await expect(page.getByRole("timer")).toContainText(/Time left: 1[45]:\d\d/);
  expect(await page.content()).not.toContain("correct_option");
  await noSideScroll(page);

  // Answer MCQ correctly (B=5), true/false wrongly: score will be 2/3.
  const mcqCard = page.getByTestId("oe-attempt-question").filter({ hasText: MCQ });
  await mcqCard.locator("label").filter({ hasText: "B. 5" }).click();
  const tfCard = page.getByTestId("oe-attempt-question").filter({ hasText: TF });
  await tfCard.locator("label").filter({ hasText: /^False/ }).click();
  await expect(page.getByText("Answers saved.")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("2 of 2 answered")).toBeVisible();
  await shot(page, "07-parent-attempt-360");

  // Reload: saved answers come back from the server, timer still running.
  await page.reload();
  await expect(page.getByTestId("oe-attempt-question")).toHaveCount(2, { timeout: 30_000 });
  await expect(
    page.getByTestId("oe-attempt-question").filter({ hasText: MCQ }).locator('input[value="B"]'),
  ).toBeChecked();
  await expect(page.getByRole("timer")).toContainText(/Time left: 1[45]:\d\d/);

  // Submit behind the answered-count confirm: score-only result.
  await page.getByRole("button", { name: "Submit quiz", exact: true }).click();
  await expect(page.getByText("2 of 2 answered. Submitting ends the attempt")).toBeVisible();
  await page.getByRole("button", { name: "Yes, submit", exact: true }).click();
  await expect(page.getByTestId("oe-parent-result")).toContainText("2 out of 3 marks", { timeout: 30_000 });
  await expect(page.getByText("Correct answers are not shown")).toBeVisible();
  await noSideScroll(page);
  await shot(page, "08-parent-result-360");

  // One attempt only: the list now offers the result, never a restart.
  await page.goto(`/parent/quizzes?child=${childId}`);
  await expect(parentRow).toContainText("Submitted", { timeout: 30_000 });
  await expect(parentRow).toContainText("2 / 3");
  await expect(parentRow.getByRole("link", { name: "Start quiz", exact: true })).toHaveCount(0);
  const parent = await token("parent");
  const quizzes = (await call("GET", `/parent/children/${childId}/online-quizzes`, undefined, parent)) as { id: string }[];
  expect((await raw("POST", `/parent/children/${childId}/online-quizzes/${quizzes[0].id}/attempt`, undefined, parent)).status()).toBe(409);

  // Staff results + unpublish refused plainly + close.
  await signIn(page, "principal");
  await page.goto(url);
  await row.getByRole("link", { name: "Open quiz", exact: true }).click();
  const result = page.getByTestId("oe-result").filter({ hasText: childName });
  await expect(result).toHaveCount(1, { timeout: 30_000 });
  await expect(result).toContainText("Submitted");
  await expect(result).toContainText("2 / 3");
  await shot(page, "09-office-results-360");
  await confirmMove(page, "Unpublish");
  await expect(page.getByText("Attempts have already started")).toBeVisible({ timeout: 30_000 });
  await confirmMove(page, "Close quiz");
  await expect(page.getByText("Closed", { exact: true }).first()).toBeVisible({ timeout: 30_000 });
  await noSideScroll(page);
});

test("expired attempt auto-marks saved answers on the parent phone", async ({ page }) => {
  const principal = await token("principal");
  const parent = await token("parent");
  const approved = (await call(
    "GET",
    `/questionbank/questions?class_id=${target.classId}&subject_id=${target.subjectId}&status=approved&limit=500`,
    undefined,
    principal,
  )) as { id: string; qtype: string }[];
  const mcq = approved.find((q) => q.qtype === "mcq");
  expect(mcq).toBeTruthy();
  const quiz = (await call(
    "POST",
    "/onlineexams/quizzes",
    {
      class_id: target.classId,
      subject_id: target.subjectId,
      title_en: `QA Expiry quiz ${RUN}`,
      duration_minutes: 15,
      question_ids: [mcq?.id],
    },
    principal,
  )) as { id: string };
  await call("POST", `/onlineexams/quizzes/${quiz.id}/publish`, undefined, principal);
  const attempt = (await call(
    "POST",
    `/parent/children/${childId}/online-quizzes/${quiz.id}/attempt`,
    undefined,
    parent,
  )) as { questions: { id: string }[] };
  await call(
    "PUT",
    `/parent/children/${childId}/online-quizzes/${quiz.id}/attempt/answers`,
    { answers: [{ quiz_question_id: attempt.questions[0].id, selected_option: "B" }] },
    parent,
  );
  // Server clock decides: backdate the expiry, the next read auto-marks.
  sql(`UPDATE online_quiz_attempts SET started_at = now() - interval '16 minutes', expires_at = now() - interval '1 minute' WHERE quiz_id = '${quiz.id}';`);

  await signIn(page, "parent");
  await page.goto(`/parent/quizzes?child=${childId}&quiz=${quiz.id}`);
  await expect(page.getByTestId("oe-parent-result")).toContainText("2 out of 2 marks", { timeout: 30_000 });
  await expect(page.getByText("Time up")).toBeVisible();
  await noSideScroll(page);
  await shot(page, "10-parent-expired-result-360");
});

test("teacher builds her own draft; accountant no access", async ({ page }) => {
  sql(`UPDATE users SET must_change_password = false WHERE username = 'teacher';`);
  const teacher = await token("teacher");
  const mine = (await call("GET", "/students/teaching-assignments/me", undefined, teacher)) as {
    class_teacher_of: { class_id: string }[];
    teaching: { class_id: string; subject_id: string }[];
  };
  const principal = await token("principal");
  const classes = (await call("GET", "/students/classes", undefined, principal)) as {
    id: string;
    subject_ids: string[];
  }[];
  const slot =
    mine.teaching[0] ??
    (mine.class_teacher_of[0]
      ? {
          class_id: mine.class_teacher_of[0].class_id,
          subject_id: classes.find((c) => c.id === mine.class_teacher_of[0].class_id)?.subject_ids[0] as string,
        }
      : undefined);
  expect(slot?.class_id && slot?.subject_id, "seeded teacher has a class + subject").toBeTruthy();
  const text = `Teacher question ${RUN}`;
  await approvedQuestion(principal, {
    class_id: slot?.class_id,
    subject_id: slot?.subject_id,
    topic: `QA Teacher ${RUN}`,
    difficulty: "easy",
    qtype: "mcq",
    marks: 1,
    text_en: text,
    text_ur: null,
    options: [
      { key: "A", text_en: "Yes", text_ur: null },
      { key: "B", text_en: "No", text_ur: null },
    ],
    correct_option: "A",
    model_answer_en: null,
    model_answer_ur: null,
  });

  await signIn(page, "teacher");
  await page.goto(`/teacher/quizzes?class=${slot?.class_id}&subject=${slot?.subject_id}`);
  await expect(page.getByRole("heading", { name: "Online quizzes", exact: true })).toBeVisible({ timeout: 30_000 });
  const add = page.locator("details").filter({ hasText: "Build a quiz" });
  if (!(await add.evaluate((el) => (el as HTMLDetailsElement).open))) {
    await add.locator("summary").click();
  }
  await add.getByLabel("Title (English)", { exact: true }).fill(TEACHER_QUIZ);
  await add.locator("label").filter({ hasText: text }).locator('input[type="checkbox"]').check();
  await add.getByRole("button", { name: "Save quiz", exact: true }).click();
  const row = page.getByTestId("oe-quiz").filter({ hasText: TEACHER_QUIZ });
  await expect(row).toHaveCount(1, { timeout: 30_000 });
  await expect(row).toContainText("Draft");
  await noSideScroll(page);
  await shot(page, "11-teacher-quizzes-360");

  await signIn(page, "accountant");
  await page.goto("/admin/quizzes");
  await expect(page.getByText(/No access|not have permission|do not have access/i).first()).toBeVisible({
    timeout: 30_000,
  });
  const accountant = await token("accountant");
  expect((await raw("GET", "/onlineexams/quizzes", undefined, accountant)).status()).toBe(403);
});

test("flag off hides everything again", async ({ page }) => {
  setPilot(false);
  const principal = await token("principal");
  expect((await raw("GET", "/onlineexams/quizzes", undefined, principal)).status()).toBe(403);
  await signIn(page, "principal");
  await page.goto("/admin/quizzes");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
  await signIn(page, "parent");
  await page.goto("/parent/quizzes");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
});
