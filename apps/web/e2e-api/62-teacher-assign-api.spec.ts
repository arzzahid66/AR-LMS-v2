import { execSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";

// Spec 62 (API mode): teacher-assignment UX fix (owner live test 2026-12-28:
// add student/staff/grade/class/subject OK, but assign teacher to a class was
// not findable and the assignment did not show). Full owner flow in the UI:
// add class -> section -> subject -> teacher -> student, then assign class
// teacher in the Teachers tab with the teaching_assignments flag OFF (the old
// dead end), verify the chip on Teachers/Sections/Classes, then flag ON for
// the subject teacher and verify the staff profile. QA rows are removed and
// flag state restored. Throwaway database only. QA_PSQL = a psql command.

const PW = "fss-dev-pass-2026";
const PSQL = process.env.QA_PSQL ?? "";
const SHOTS =
  process.env.TEACHER_ASSIGN_SHOTS ??
  `${process.env.HOME}/workspace/AR-LMS-v2-screenshots/teacher-assign-fix`;
const S = "al-noor";
const RUN = Date.now().toString(36);
const CLASS = `QA Assign Grade ${RUN}`;
const SUBJECT = `QA Assign Subject ${RUN}`;
const TEACHER = `QA Assign Teacher ${RUN}`;
const STUDENT = `QAAssign${RUN}`;

test.skip(!PSQL, "needs a throwaway database (QA_PSQL set)");
test.describe.configure({ mode: "serial", timeout: 240_000 });

const sql = (statement: string) =>
  execSync(`${PSQL} -v ON_ERROR_STOP=1 -tA`, {
    input: `SET app.user_id = '00000000-0000-0000-0000-000000000000';\nSELECT set_config('app.tenant_id', id::text, false) FROM tenants WHERE slug = '${S}';\n${statement}`,
  }).toString();
const lastLine = (out: string) => out.trim().split("\n").pop()?.trim() ?? "";
const prior: Record<string, boolean> = {};
const flagOn = (key: string) =>
  sql(
    `UPDATE feature_flags SET stage = 'pilot' WHERE key = '${key}' AND stage = 'off';` +
      `INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, '${key}' ON CONFLICT DO NOTHING;`,
  );
const flagOff = (key: string) =>
  sql(
    `DELETE FROM feature_flag_tenants WHERE flag_key = '${key}' AND tenant_id = current_setting('app.tenant_id')::uuid;` +
      `UPDATE feature_flags SET stage = 'off' WHERE key = '${key}' AND NOT EXISTS (SELECT 1 FROM feature_flag_tenants WHERE flag_key = '${key}');`,
  );
const cleanup = () =>
  sql(
    `DELETE FROM teaching_assignments WHERE staff_id IN (SELECT id FROM staff WHERE name LIKE '%${RUN}%')` +
      ` OR section_id IN (SELECT s.id FROM sections s JOIN classes c ON c.id = s.class_id WHERE c.name LIKE '%${RUN}%');` +
      `UPDATE sections SET class_teacher_id = NULL WHERE class_teacher_id IN (SELECT id FROM staff WHERE name LIKE '%${RUN}%');` +
      `DELETE FROM enrollments WHERE student_id IN (SELECT id FROM students WHERE first_name LIKE '%${RUN}%');` +
      `DELETE FROM student_guardians WHERE student_id IN (SELECT id FROM students WHERE first_name LIKE '%${RUN}%');` +
      `DELETE FROM students WHERE first_name LIKE '%${RUN}%';` +
      `DELETE FROM guardians WHERE first_name LIKE '%${RUN}%';` +
      `DELETE FROM sections WHERE class_id IN (SELECT id FROM classes WHERE name LIKE '%${RUN}%');` +
      `DELETE FROM class_subjects WHERE class_id IN (SELECT id FROM classes WHERE name LIKE '%${RUN}%');` +
      `DELETE FROM classes WHERE name LIKE '%${RUN}%';` +
      `DELETE FROM subjects WHERE name LIKE '%${RUN}%';` +
      `DELETE FROM staff WHERE name LIKE '%${RUN}%';`,
  );

test.beforeAll(async () => {
  for (const key of ["teaching_assignments", "staff_profile"]) {
    prior[key] =
      lastLine(
        sql(
          `SELECT count(*) FROM feature_flag_tenants WHERE flag_key = '${key}' AND tenant_id = current_setting('app.tenant_id')::uuid;`,
        ),
      ) === "1";
    flagOff(key); // start exactly like the owner's school: both flags off
  }
  cleanup();
});

test.afterAll(async () => {
  try {
    cleanup();
    for (const key of Object.keys(prior)) {
      if (prior[key]) flagOn(key);
      else flagOff(key);
    }
  } catch {
    // best effort: the throwaway DB is discarded anyway
  }
});

async function signIn(page: Page) {
  await page.context().clearCookies();
  await page.goto(`/login?school=${S}`);
  await page.getByLabel("Username").fill("admin");
  await page.getByLabel("Password", { exact: true }).fill(PW);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/admin\/attendance$/, { timeout: 30_000 });
}
const noSideScroll = async (page: Page) =>
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    page.url(),
  ).toBe(true);
async function shot(page: Page, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: false });
}

test("owner flow setup: add class, section, subject, teacher, student", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);

  // Add a class (grade level).
  await page.goto("/admin/academics?tab=classes");
  await page.locator("summary", { hasText: "Add a class" }).click();
  await page.getByLabel("Class name").fill(CLASS);
  await page.getByLabel(/Grade order/).fill("98");
  await page.getByRole("button", { name: "Add class", exact: true }).click();
  await expect(page.locator("main")).toContainText(CLASS, { timeout: 30_000 });
  await shot(page, "01-added-class");

  // Add a section inside it.
  await page.goto("/admin/academics?tab=sections");
  await page.locator("summary", { hasText: "Add a section" }).click();
  await page.getByLabel("Class", { exact: true }).selectOption({ label: CLASS });
  await page.getByLabel("Section name").fill("A");
  await page.getByRole("button", { name: "Add section" }).click();
  await expect(page.locator("main")).toContainText(`${CLASS} - A`, { timeout: 30_000 });
  // The empty state is visible before any assignment.
  await expect(page.getByText("No teacher assigned").first()).toBeVisible();
  await shot(page, "02-added-section-no-teacher");

  // Add a subject and pick it for the class.
  await page.goto("/admin/academics?tab=subjects");
  await page.locator("summary", { hasText: "Add subject" }).click();
  await page.getByLabel("Subject name").fill(SUBJECT);
  await page.getByRole("button", { name: "Add subject", exact: true }).click();
  await expect(page.locator("main")).toContainText(SUBJECT, { timeout: 30_000 });
  const classCard = page.locator("section, div").filter({ hasText: CLASS }).last();
  await page
    .locator("label", { hasText: SUBJECT })
    .last()
    .locator("input[type=checkbox]")
    .check();
  await classCard.getByRole("button", { name: "Save subjects" }).last().click();
  await expect(page.getByText("Saved.").first()).toBeVisible({ timeout: 30_000 });
  await shot(page, "03-added-subject");

  // Add the teacher as a staff member.
  await page.goto("/admin/staff/new");
  await page.getByLabel("Full name").fill(TEACHER);
  await page.getByLabel("Designation").fill("Teacher");
  await page.getByLabel("Phone").fill("0300 5550199");
  await page.getByRole("button", { name: "Add staff member" }).click();
  await page.goto(`/admin/staff?q=${encodeURIComponent(TEACHER)}`);
  await expect(page.locator("main")).toContainText(TEACHER, { timeout: 30_000 });
  // Staff list has a clear way to assign, even with the profile flag off.
  await expect(page.getByRole("link", { name: `Assign classes: ${TEACHER}` })).toBeVisible();
  await shot(page, "04-added-teacher-staff-list");

  // Add a student into the section.
  await page.goto("/admin/students/new");
  await page.getByLabel("First name").fill(STUDENT);
  await page.getByLabel("Last name").fill("Khan");
  await page.getByLabel("Class and section").selectOption({ label: `${CLASS} - A` });
  await page.getByLabel("Guardian name", { exact: true }).fill(`Guardian ${RUN}`);
  await page.getByLabel("Phone").first().fill("0300 7770199");
  await page.getByRole("button", { name: "Add student" }).click();
  await expect(page.getByRole("heading", { name: `${STUDENT} Khan` })).toBeVisible({
    timeout: 30_000,
  });
  await shot(page, "05-added-student");
});

test("Teachers tab, flag OFF: assign class teacher, chip shows everywhere", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  await page.goto("/admin/academics?tab=teaching");
  const card = page.locator("li").filter({ hasText: `${CLASS} - A` }).last();
  await expect(card).toContainText("No teacher assigned", { timeout: 30_000 });
  await expect(
    card.getByRole("button", { name: `Assign class teacher: ${CLASS} - A` }),
  ).toBeVisible();
  await shot(page, "06-teachers-tab-flag-off-assign-button");

  await card.getByRole("button", { name: `Assign class teacher: ${CLASS} - A` }).click();
  const picker = card.getByLabel("Class teacher", { exact: true });
  const value = await picker.locator("option", { hasText: TEACHER }).getAttribute("value");
  await picker.selectOption(value!);
  await shot(page, "07-assign-class-teacher-picker");
  await card.getByRole("button", { name: "Save class teacher" }).click();
  await expect(card.getByText(`Class teacher: ${TEACHER}`)).toBeVisible({ timeout: 30_000 });
  await shot(page, "08-class-teacher-assigned-chip");

  // Same assignment visible on Sections and Classes without hunting.
  await page.goto("/admin/academics?tab=sections");
  await expect(page.getByText(`Class teacher: ${TEACHER}`).first()).toBeVisible({
    timeout: 30_000,
  });
  await shot(page, "09-sections-tab-chip");
  await page.goto("/admin/academics?tab=classes");
  await expect(page.getByText(`${CLASS} - A: ${TEACHER}`).first()).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByRole("link", { name: /Assign teachers/ }).first()).toBeVisible();
  await shot(page, "10-classes-tab-chip");
});

test("flag ON: assign subject teacher; staff profile shows both assignments", async ({ page }) => {
  flagOn("teaching_assignments");
  flagOn("staff_profile");
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  await page.goto("/admin/academics?tab=teaching");
  const card = page.locator("li").filter({ hasText: `${CLASS} - A` }).last();
  await expect(card).toContainText(`Class teacher: ${TEACHER}`, { timeout: 30_000 });
  await expect(card).toContainText(SUBJECT);
  await expect(card).toContainText("No teacher assigned");
  await shot(page, "11-subject-no-teacher-assigned");

  await card.getByRole("button", { name: "Assign teacher", exact: true }).click();
  const picker = page.getByLabel(`Teacher for ${SUBJECT}`);
  const value = await picker.locator("option", { hasText: TEACHER }).getAttribute("value");
  await picker.selectOption(value!);
  await card.getByRole("button", { name: "Save teacher" }).click();
  await expect(card).toContainText(TEACHER, { timeout: 30_000 });
  await expect(card).toContainText("All subjects have a teacher");
  await shot(page, "12-subject-teacher-assigned");

  // Staff profile: both assignments as chips, assign buttons plainly named.
  await page.goto(`/admin/staff?q=${encodeURIComponent(TEACHER)}`);
  await page.getByRole("link", { name: `Assign classes: ${TEACHER}` }).click();
  await expect(page.getByText("Assigned classes")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("main")).toContainText(`${CLASS} - A`);
  await expect(page.locator("main")).toContainText(`${SUBJECT} · ${CLASS} - A`);
  await expect(page.getByRole("button", { name: "Assign class teacher" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Assign subject teacher" })).toBeVisible();
  await shot(page, "13-staff-profile-assigned-classes");

  // Phone width: Teachers tab still clear, no sideways scroll.
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto("/admin/academics?tab=teaching");
  await expect(page.getByText(`Class teacher: ${TEACHER}`).first()).toBeVisible({
    timeout: 30_000,
  });
  await noSideScroll(page);
  await shot(page, "14-teachers-tab-360");
});
