import { execSync } from "node:child_process";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// Phase 2: class syllabus (module syllabus + flag class_syllabus, pilot
// al-noor) at 360px: flag off = APIs 403, no links, routes 404; pilot on =
// principal adds two topics for the seeded parent's child's class + subject
// through the form, marks one covered for the child's section (progress
// 50%), reorders with the up button, edits a title, switches the other topic
// off (progress 100% of the remaining one), the parent sees only the active
// topic with its covered tick and progress, the accountant gets no access,
// flag off hides everything again.
// Turns the module/flag on/off on al-noor and creates QA topics/coverage
// (all deleted afterwards): throwaway database only. QA_PSQL = a psql
// command, as in 55-certificates-api.spec.ts.

const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PSQL = process.env.QA_PSQL ?? "";
const S = "al-noor";
const RUN = Date.now().toString(36);
const CHAPTER = `QA Chapter ${RUN}`;
const TOPIC_A = `QA Fractions ${RUN}`;
const TOPIC_B = `QA Decimals ${RUN}`;

test.skip(!PSQL, "needs a throwaway database (QA_PSQL set)");
test.describe.configure({ mode: "serial", timeout: 240_000 });

let api: APIRequestContext;
let admin = "";
let modulePrior: boolean | null = null; // null = no tenant_modules row before
let flagPrior = { stage: "off", pilot: false };
let childId = "";
let target = { classId: "", subjectId: "", sectionId: "", sectionName: "", subjectName: "" };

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

function setPilot(on: boolean) {
  if (on) {
    sql(
      `UPDATE feature_flags SET stage = 'pilot' WHERE key = 'class_syllabus' AND stage = 'off';` +
        `INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, 'class_syllabus' ON CONFLICT DO NOTHING;` +
        `INSERT INTO tenant_modules (tenant_id, module_key, enabled) SELECT current_setting('app.tenant_id')::uuid, 'syllabus', true ON CONFLICT (tenant_id, module_key) DO UPDATE SET enabled = true;`,
    );
  } else {
    sql(
      `DELETE FROM feature_flag_tenants WHERE flag_key = 'class_syllabus' AND tenant_id = current_setting('app.tenant_id')::uuid;`,
    );
    if (flagPrior.pilot)
      sql(
        `INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, 'class_syllabus' ON CONFLICT DO NOTHING;`,
      );
    sql(
      `UPDATE feature_flags SET stage = '${flagPrior.stage}' WHERE key = 'class_syllabus'` +
        (flagPrior.stage === "off"
          ? ` AND NOT EXISTS (SELECT 1 FROM feature_flag_tenants WHERE flag_key = 'class_syllabus')`
          : "") +
        `;`,
    );
    if (modulePrior === null)
      sql(
        `DELETE FROM tenant_modules WHERE module_key = 'syllabus' AND tenant_id = current_setting('app.tenant_id')::uuid;`,
      );
    else
      sql(
        `UPDATE tenant_modules SET enabled = ${modulePrior} WHERE module_key = 'syllabus' AND tenant_id = current_setting('app.tenant_id')::uuid;`,
      );
  }
}

const cleanup = () => {
  sql(
    // Coverage first (FKs do not cascade). Syllabus rows on the pilot school
    // are this spec's QA rows (the feature ships flag-off).
    `DELETE FROM syllabus_coverage;` + `DELETE FROM syllabus_topics;`,
  );
};

test.beforeAll(async ({ playwright }) => {
  api = await playwright.request.newContext();
  admin = await token("admin");
  const prior = lastLine(sql(`SELECT enabled FROM tenant_modules WHERE module_key = 'syllabus';`));
  modulePrior = prior === "" ? null : prior === "t" || prior === "true";
  flagPrior = {
    stage: lastLine(sql(`SELECT stage FROM feature_flags WHERE key = 'class_syllabus';`)),
    pilot:
      lastLine(
        sql(
          `SELECT count(*) FROM feature_flag_tenants WHERE flag_key = 'class_syllabus' AND tenant_id = current_setting('app.tenant_id')::uuid;`,
        ),
      ) !== "0",
  };
  setPilot(false); // start from off, whatever a previous run left
  cleanup();

  const parent = await token("parent");
  const children = (await call("GET", "/parent/children", undefined, parent)) as { id: string }[];
  expect(children.length, "seeded parent has a child").toBeGreaterThanOrEqual(1);
  childId = children[0].id;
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
  await expect(page).toHaveURL(/\/(parent|admin\/(attendance|fees))$/, { timeout: 30_000 });
}
const noSideScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), page.url()).toBe(true);

test("flag off: APIs 403, no links, syllabus routes 404", async ({ page }) => {
  setPilot(false);
  const principal = await token("principal");
  const classes = (await call("GET", "/students/classes", undefined, principal)) as {
    id: string;
    subject_ids: string[];
  }[];
  const withSubject = classes.find((c) => c.subject_ids.length > 0);
  expect(withSubject, "a seeded class teaches a subject").toBeTruthy();
  const pair = `class_id=${withSubject?.id}&subject_id=${withSubject?.subject_ids[0]}`;
  expect((await raw("GET", `/syllabus/topics?${pair}`, undefined, principal)).status()).toBe(403);
  expect((await raw("GET", `/syllabus/progress?${pair}`, undefined, principal)).status()).toBe(403);
  const parent = await token("parent");
  expect((await raw("GET", `/parent/children/${childId}/syllabus`, undefined, parent)).status()).toBe(403);
  expect((await raw("GET", `/syllabus/topics?${pair}`, undefined, "")).status()).toBe(401);

  await signIn(page, "principal");
  await page.goto("/home");
  await expect(page.getByRole("link", { name: "Syllabus", exact: true })).toHaveCount(0);
  await page.goto("/admin/syllabus");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
  await page.goto("/teacher/syllabus");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });

  await signIn(page, "parent");
  await page.goto("/parent/syllabus");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
});

test("office: add topics, mark covered, progress, reorder, edit, switch off", async ({ page }) => {
  setPilot(true);
  // The child's own class/section/subject, so the parent check below is real.
  const parent = await token("parent");
  const syllabus = (await call("GET", `/parent/children/${childId}/syllabus`, undefined, parent)) as {
    class_id: string | null;
    section_id: string | null;
    section_name: string | null;
    subjects: { subject_id: string; subject_name: string }[];
  };
  expect(syllabus.class_id && syllabus.section_id && syllabus.subjects.length > 0, "child is enrolled with subjects").toBeTruthy();
  target = {
    classId: syllabus.class_id as string,
    sectionId: syllabus.section_id as string,
    sectionName: syllabus.section_name as string,
    subjectId: syllabus.subjects[0].subject_id,
    subjectName: syllabus.subjects[0].subject_name,
  };
  const url = `/admin/syllabus?class=${target.classId}&subject=${target.subjectId}&section=${target.sectionId}`;

  await signIn(page, "principal");
  await page.goto(url);
  await expect(page.getByRole("heading", { name: "Syllabus", exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("No topics yet for this class and subject.")).toBeVisible();
  await noSideScroll(page);

  // Add two topics in one chapter (the add form is open when none exist).
  for (const title of [TOPIC_A, TOPIC_B]) {
    const add = page.locator("details").filter({ hasText: "Add a topic" });
    if (!(await add.getByLabel("Topic title", { exact: true }).isVisible())) {
      await add.locator("summary").click();
    }
    await add.getByLabel("Topic title", { exact: true }).fill(title);
    await add.getByLabel(/Chapter/).fill(CHAPTER);
    await add.getByLabel(/Term/).fill("First term");
    await add.getByRole("button", { name: "Save topic", exact: true }).click();
    await expect(page.getByTestId("syllabus-topic").filter({ hasText: title })).toHaveCount(1, { timeout: 30_000 });
  }
  await expect(page.getByRole("heading", { name: CHAPTER })).toBeVisible();
  await noSideScroll(page);

  // Mark the first topic covered for the child's section.
  const rowA = page.getByTestId("syllabus-topic").filter({ hasText: TOPIC_A });
  await rowA.locator("summary").filter({ hasText: "Mark covered" }).click();
  await rowA.getByLabel(/Note/).fill("Finished in class");
  await rowA.getByRole("button", { name: "Mark covered", exact: true }).click();
  await expect(rowA).toContainText("Covered", { timeout: 30_000 });
  await expect(page.getByText("1 of 2 topics covered").first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("50%").first()).toBeVisible();

  const principal = await token("principal");
  const progress = (await call(
    "GET",
    `/syllabus/progress?class_id=${target.classId}&subject_id=${target.subjectId}`,
    undefined,
    principal,
  )) as { total_topics: number; sections: { section_id: string; covered_topics: number; percent: number }[] };
  expect(progress.total_topics).toBe(2);
  expect(progress.sections.find((s) => s.section_id === target.sectionId)).toMatchObject({
    covered_topics: 1,
    percent: 50,
  });

  // Reorder: move B above A, then edit A's title.
  const rowB = page.getByTestId("syllabus-topic").filter({ hasText: TOPIC_B });
  await rowB.getByRole("button", { name: `Move ${TOPIC_B} up` }).click();
  await expect(page.getByTestId("syllabus-topic").first()).toContainText(TOPIC_B, { timeout: 30_000 });
  await rowA.locator("summary").filter({ hasText: "Edit topic" }).click();
  await rowA.getByLabel("Topic title", { exact: true }).fill(`${TOPIC_A} (revised)`);
  await rowA.getByRole("button", { name: "Save topic", exact: true }).click();
  await expect(page.getByTestId("syllabus-topic").filter({ hasText: `${TOPIC_A} (revised)` })).toHaveCount(1, {
    timeout: 30_000,
  });

  // Switch B off: progress now counts only the covered active topic.
  await rowB.locator("summary").filter({ hasText: "Edit topic" }).click();
  await rowB.getByRole("button", { name: "Switch off", exact: true }).click();
  await expect(rowB).toContainText("Switched off", { timeout: 30_000 });
  await expect(page.getByText("1 of 1 topics covered").first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("100%").first()).toBeVisible();
  await noSideScroll(page);
});

test("parent sees covered active topic and progress; accountant no access", async ({ page }) => {
  await signIn(page, "parent");
  await page.goto(`/parent/syllabus?child=${childId}`);
  const subject = page.getByTestId("parent-syllabus-subject").filter({ hasText: target.subjectName });
  await expect(subject).toHaveCount(1, { timeout: 30_000 });
  await expect(subject).toContainText("100%");
  await expect(subject).toContainText("1 of 1 topics covered");
  await expect(subject.getByTestId("parent-syllabus-topic")).toHaveCount(1);
  await expect(subject).toContainText(`${TOPIC_A} (revised)`);
  await expect(subject).toContainText("Covered");
  await expect(subject).not.toContainText(TOPIC_B);
  await noSideScroll(page);

  await signIn(page, "accountant");
  await page.goto("/admin/syllabus");
  await expect(page.getByText(/No access|not have permission|do not have access/i).first()).toBeVisible({
    timeout: 30_000,
  });
  const accountant = await token("accountant");
  expect(
    (
      await raw(
        "GET",
        `/syllabus/topics?class_id=${target.classId}&subject_id=${target.subjectId}`,
        undefined,
        accountant,
      )
    ).status(),
  ).toBe(403);
});

test("flag off hides everything again", async ({ page }) => {
  setPilot(false);
  const principal = await token("principal");
  expect(
    (
      await raw(
        "GET",
        `/syllabus/topics?class_id=${target.classId}&subject_id=${target.subjectId}`,
        undefined,
        principal,
      )
    ).status(),
  ).toBe(403);
  await signIn(page, "principal");
  await page.goto("/admin/syllabus");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
  await signIn(page, "parent");
  await page.goto("/parent/syllabus");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
});
