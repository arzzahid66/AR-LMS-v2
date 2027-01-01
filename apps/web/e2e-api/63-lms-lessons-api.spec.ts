import { execSync } from "node:child_process";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// Phase 3: LMS lessons (module lms + flag lms_basics, pilot al-noor) at
// 360px: flag off = APIs 403, no links, routes 404; pilot on = principal
// adds a draft lesson (EN + UR titles, video + PDF links) for the seeded
// parent's child's class + subject, the parent cannot see the draft,
// publish (two-tap confirm) shows it to the parent with external links,
// edit + unpublish hides it again, re-publish + archive locks it; the
// seeded class teacher adds + publishes her own lesson from the teacher
// screen; the accountant gets no access; flag off hides everything again.
// Turns the module/flag on/off on al-noor and creates QA lessons (all
// deleted afterwards): throwaway database only. QA_PSQL = a psql command,
// as in 56-syllabus-api.spec.ts.

const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PSQL = process.env.QA_PSQL ?? "";
const S = "al-noor";
const RUN = Date.now().toString(36);
const TITLE = `QA Fractions video ${RUN}`;
const TITLE_UR = "کسریں کی ویڈیو";
const TEACHER_TITLE = `QA Teacher lesson ${RUN}`;
const VIDEO = "https://www.youtube.com/watch?v=qa-lesson";
const PDF = "https://drive.google.com/file/d/qa-lesson/view";
const SHOTS =
  process.env.SCREENSHOT_DIR ??
  `${process.env.HOME}/workspace/AR-LMS-v2-lms-basics/docs/handoffs/screenshots/phase3-lms-basics`;
const shot = async (page: Page, name: string) => {
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

test.skip(!PSQL, "needs a throwaway database (QA_PSQL set)");
test.describe.configure({ mode: "serial", timeout: 240_000 });

let api: APIRequestContext;
let admin = "";
let modulePrior: boolean | null = null; // null = no tenant_modules row before
let flagPrior = { stage: "off", pilot: false };
let childId = "";
let target = { classId: "", subjectId: "", subjectName: "" };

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
      `UPDATE feature_flags SET stage = 'pilot' WHERE key = 'lms_basics' AND stage = 'off';` +
        `INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, 'lms_basics' ON CONFLICT DO NOTHING;` +
        `INSERT INTO tenant_modules (tenant_id, module_key, enabled) SELECT current_setting('app.tenant_id')::uuid, 'lms', true ON CONFLICT (tenant_id, module_key) DO UPDATE SET enabled = true;`,
    );
  } else {
    sql(
      `DELETE FROM feature_flag_tenants WHERE flag_key = 'lms_basics' AND tenant_id = current_setting('app.tenant_id')::uuid;`,
    );
    if (flagPrior.pilot)
      sql(
        `INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, 'lms_basics' ON CONFLICT DO NOTHING;`,
      );
    sql(
      `UPDATE feature_flags SET stage = '${flagPrior.stage}' WHERE key = 'lms_basics'` +
        (flagPrior.stage === "off"
          ? ` AND NOT EXISTS (SELECT 1 FROM feature_flag_tenants WHERE flag_key = 'lms_basics')`
          : "") +
        `;`,
    );
    if (modulePrior === null)
      sql(
        `DELETE FROM tenant_modules WHERE module_key = 'lms' AND tenant_id = current_setting('app.tenant_id')::uuid;`,
      );
    else
      sql(
        `UPDATE tenant_modules SET enabled = ${modulePrior} WHERE module_key = 'lms' AND tenant_id = current_setting('app.tenant_id')::uuid;`,
      );
  }
}

const cleanup = () => {
  // Lesson rows on the pilot school are this spec's QA rows (flag ships off).
  // The seeded teacher's first-login password change is restored too.
  sql(
    `DELETE FROM lms_lessons;` +
      `UPDATE users SET must_change_password = true WHERE lower(username) = 'teacher';`,
  );
};

test.beforeAll(async ({ playwright }) => {
  api = await playwright.request.newContext();
  admin = await token("admin");
  const prior = lastLine(sql(`SELECT enabled FROM tenant_modules WHERE module_key = 'lms';`));
  modulePrior = prior === "" ? null : prior === "t" || prior === "true";
  flagPrior = {
    stage: lastLine(sql(`SELECT stage FROM feature_flags WHERE key = 'lms_basics';`)),
    pilot:
      lastLine(
        sql(
          `SELECT count(*) FROM feature_flag_tenants WHERE flag_key = 'lms_basics' AND tenant_id = current_setting('app.tenant_id')::uuid;`,
        ),
      ) !== "0",
  };
  setPilot(false); // start from off, whatever a previous run left
  cleanup();

  const parent = await token("parent");
  const children = (await call("GET", "/parent/children", undefined, parent)) as {
    id: string;
    class_name: string | null;
  }[];
  expect(children.length, "seeded parent has a child").toBeGreaterThanOrEqual(1);
  childId = children[0].id;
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

/** Two-tap confirm buttons (publish/unpublish/archive): arm, then submit. */
async function confirmMove(page: Page, rowTitle: string, label: string) {
  const row = page.getByTestId("lms-lesson").filter({ hasText: rowTitle });
  await row.getByRole("button", { name: label, exact: true }).click();
  await row.getByRole("button", { name: "Tap again to confirm", exact: true }).click();
}

test("flag off: APIs 403, no links, lesson routes 404", async ({ page }) => {
  setPilot(false);
  const principal = await token("principal");
  expect((await raw("GET", "/lms/lessons", undefined, principal)).status()).toBe(403);
  const parent = await token("parent");
  expect((await raw("GET", `/parent/children/${childId}/lessons`, undefined, parent)).status()).toBe(403);
  expect((await raw("GET", "/lms/lessons", undefined, "")).status()).toBe(401);

  await signIn(page, "principal");
  await page.goto("/home");
  await expect(page.getByRole("link", { name: "Lessons", exact: true })).toHaveCount(0);
  await page.goto("/admin/lessons");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
  await page.goto("/teacher/lessons");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });

  await signIn(page, "parent");
  await page.goto("/parent/lessons");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
});

test("office: add draft, parent cannot see it, publish, edit, unpublish, archive", async ({ page }) => {
  setPilot(true);
  const url = `/admin/lessons?class=${target.classId}&subject=${target.subjectId}`;

  await signIn(page, "principal");
  const officePage = await page.goto(url);
  // Drafts are never stored by any cache: page and API both say no-store.
  expect(officePage?.headers()["cache-control"]).toContain("no-store");
  const principal = await token("principal");
  expect((await raw("GET", "/lms/lessons", undefined, principal)).headers()["cache-control"]).toBe("no-store");
  // Sidebar entry: at 360px it lives in the menu drawer (Classes & study group).
  await page.getByRole("button", { name: "Open menu" }).click();
  await expect(page.getByRole("link", { name: "Lessons", exact: true }).first()).toBeVisible({ timeout: 30_000 });
  await shot(page, "02-sidebar-lessons-360");
  await page.getByRole("link", { name: "Lessons", exact: true }).first().click();
  await expect(page.getByRole("heading", { name: "Lessons", exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("No lessons match.")).toBeVisible();
  await noSideScroll(page);

  // Add a draft with EN + UR titles and both links (add form open: none yet).
  const add = page.locator("details").filter({ hasText: "Add a lesson" });
  await shot(page, "03-office-add-lesson-360");
  await add.getByLabel("Title (English)", { exact: true }).fill(TITLE);
  await add.getByLabel("Title (Urdu)", { exact: true }).fill(TITLE_UR);
  await add.getByLabel("Video link", { exact: true }).fill(VIDEO);
  await add.getByLabel("PDF link", { exact: true }).fill(PDF);
  await add.getByRole("button", { name: "Save lesson", exact: true }).click();
  const row = page.getByTestId("lms-lesson").filter({ hasText: TITLE });
  await expect(row).toHaveCount(1, { timeout: 30_000 });
  await expect(row).toContainText("Draft");
  await expect(row).toContainText(TITLE_UR);
  await noSideScroll(page);
  await shot(page, "01-office-lessons-360");

  // A draft never reaches the parent.
  await signIn(page, "parent");
  await page.goto(`/parent/lessons?child=${childId}`);
  await expect(page.getByRole("heading", { name: "Lessons", exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(TITLE)).toHaveCount(0);
  await expect(page.getByText("No lessons have been published for this child's class yet.")).toBeVisible();

  // Publish: now the parent sees it, with both external links.
  await signIn(page, "principal");
  await page.goto(url);
  await confirmMove(page, TITLE, "Publish");
  await expect(row).toContainText("Published", { timeout: 30_000 });

  await signIn(page, "parent");
  const parentPage = await page.goto(`/parent/lessons?child=${childId}`);
  expect(parentPage?.headers()["cache-control"]).toContain("no-store");
  const subject = page.getByTestId("parent-lessons-subject").filter({ hasText: target.subjectName });
  await expect(subject).toHaveCount(1, { timeout: 30_000 });
  const parentRow = subject.getByTestId("parent-lesson").filter({ hasText: TITLE });
  await expect(parentRow).toHaveCount(1);
  await expect(parentRow).toContainText(TITLE_UR);
  await expect(parentRow.getByRole("link", { name: "Watch video" })).toHaveAttribute("href", VIDEO);
  await expect(parentRow.getByRole("link", { name: "Watch video" })).toHaveAttribute("target", "_blank");
  await expect(parentRow.getByRole("link", { name: "Open PDF" })).toHaveAttribute("href", PDF);
  await noSideScroll(page);
  await shot(page, "05-parent-lessons-360");

  // A long unbroken title/description cannot push the 360px page sideways.
  const longTitle = `QA${"VeryLongUnbrokenLessonTitle".repeat(4)}${RUN}`;
  const longLesson = (await call(
    "POST",
    "/lms/lessons",
    {
      class_id: target.classId,
      subject_id: target.subjectId,
      title_en: longTitle,
      description_en: "word".repeat(60),
      video_url: VIDEO,
    },
    principal,
  )) as { id: string };
  await call("POST", `/lms/lessons/${longLesson.id}/publish`, undefined, principal);
  await page.goto(`/parent/lessons?child=${childId}`);
  await expect(page.getByTestId("parent-lesson").filter({ hasText: longTitle })).toHaveCount(1, {
    timeout: 30_000,
  });
  await noSideScroll(page);
  await call("POST", `/lms/lessons/${longLesson.id}/archive`, undefined, principal);

  // Desktop width: same published list, no side scroll.
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/parent/lessons?child=${childId}`);
  await expect(page.getByTestId("parent-lesson").filter({ hasText: TITLE })).toHaveCount(1, {
    timeout: 30_000,
  });
  await noSideScroll(page);
  await shot(page, "06-parent-lessons-desktop");
  await page.setViewportSize({ width: 360, height: 800 });

  // Edit the title, then unpublish: the parent loses it again.
  await signIn(page, "principal");
  await page.goto(url);
  await row.locator("summary").filter({ hasText: "Edit lesson" }).click();
  await row.getByLabel("Title (English)", { exact: true }).fill(`${TITLE} (revised)`);
  await row.getByRole("button", { name: "Save lesson", exact: true }).click();
  await expect(page.getByTestId("lms-lesson").filter({ hasText: `${TITLE} (revised)` })).toHaveCount(1, {
    timeout: 30_000,
  });
  await confirmMove(page, `${TITLE} (revised)`, "Unpublish");
  await expect(page.getByTestId("lms-lesson").filter({ hasText: TITLE })).toContainText("Draft", {
    timeout: 30_000,
  });

  await signIn(page, "parent");
  await page.goto(`/parent/lessons?child=${childId}`);
  await expect(page.getByText(TITLE)).toHaveCount(0, { timeout: 30_000 });

  // Re-publish, then archive: locked, and gone from the parent for good.
  await signIn(page, "principal");
  await page.goto(url);
  await confirmMove(page, TITLE, "Publish");
  await expect(page.getByTestId("lms-lesson").filter({ hasText: TITLE })).toContainText("Published", {
    timeout: 30_000,
  });
  await confirmMove(page, TITLE, "Archive");
  const archived = page.getByTestId("lms-lesson").filter({ hasText: TITLE });
  await expect(archived).toContainText("Archived", { timeout: 30_000 });
  await expect(archived.getByRole("button", { name: "Publish", exact: true })).toHaveCount(0);
  await noSideScroll(page);
});

test("teacher adds and publishes her own lesson; accountant no access", async ({ page }) => {
  // The seeded teacher is class teacher of a seeded section; only her
  // first-login password change stands in the way (restored in cleanup).
  sql(`UPDATE users SET must_change_password = false WHERE lower(username) = 'teacher';`);
  await signIn(page, "teacher");
  await page.goto("/teacher/lessons");
  await expect(page.getByRole("heading", { name: "Lessons", exact: true })).toBeVisible({ timeout: 30_000 });
  const add = page.locator("details").filter({ hasText: "Add a lesson" });
  if (!(await add.getByLabel("Title (English)", { exact: true }).isVisible())) {
    await add.locator("summary").click();
  }
  await add.getByLabel("Title (English)", { exact: true }).fill(TEACHER_TITLE);
  await add.getByLabel("Video link", { exact: true }).fill(VIDEO);
  await add.getByRole("button", { name: "Save lesson", exact: true }).click();
  const row = page.getByTestId("lms-lesson").filter({ hasText: TEACHER_TITLE });
  await expect(row).toHaveCount(1, { timeout: 30_000 });
  await expect(row).toContainText("Draft");
  await confirmMove(page, TEACHER_TITLE, "Publish");
  await expect(row).toContainText("Published", { timeout: 30_000 });
  await noSideScroll(page);
  await shot(page, "04-teacher-lessons-360");

  await signIn(page, "accountant");
  await page.goto("/admin/lessons");
  await expect(page.getByText(/No access|not have permission|do not have access/i).first()).toBeVisible({
    timeout: 30_000,
  });
  const accountant = await token("accountant");
  expect((await raw("GET", "/lms/lessons", undefined, accountant)).status()).toBe(403);
});

test("flag off hides everything again", async ({ page }) => {
  setPilot(false);
  const principal = await token("principal");
  expect((await raw("GET", "/lms/lessons", undefined, principal)).status()).toBe(403);
  await signIn(page, "principal");
  await page.goto("/admin/lessons");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
  await signIn(page, "parent");
  await page.goto("/parent/lessons");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
});
