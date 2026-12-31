import { execSync } from "node:child_process";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// Phase 2: exams & result cards (module exams + flag exams_results, pilot
// al-noor) at 360px: flag off = APIs 403, no links, routes 404; pilot on =
// office creates an exam + two-paper date sheet through the forms, an
// over-total mark is refused in plain words with nothing saved, office bulk
// marks (one absent), the assigned subject teacher sees only their paper and
// edits its marks (the other paper's sheet is 404), parents see nothing
// before publish (list/detail/print 404, office print is a preview), publish
// locks edits (UI banner + API 409) and parents then see only their own
// child's result (sibling section has no papers), print card + roll slip are
// one A4 portrait page each, the 8-tab parent bottom bar (announcements +
// diary + timetable + exams + parent_pwa on) keeps every label whole,
// unpublish hides it from parents again, and flag off hides everything.
// Turns flags/modules on/off on al-noor, relinks one staff record to a temp
// teacher login, seeds that teacher's teaching assignment and creates a temp
// user + exam (all restored or deleted afterwards): throwaway database only.
// QA_PSQL = a psql command, as in 50-timetable-api.spec.ts.

const PW = "fss-dev-pass-2026";
const OWN = "Exams-own-pass-77!";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PSQL = process.env.QA_PSQL ?? "";
const S = "al-noor";
const RUN = Date.now().toString(36);
const teacherUser = `ex-t-${RUN}`;
const EXAM_NAME = `QA-EX ${RUN}`;

test.skip(!PSQL, "needs a throwaway database (QA_PSQL set)");
test.describe.configure({ mode: "serial", timeout: 180_000 });

let api: APIRequestContext;
let admin = "";
const modulePrior = new Map<string, boolean | null>(); // null = no tenant_modules row before
const flagPrior = new Map<string, { stage: string; pilot: boolean }>();
let staffId = ""; // class teacher of the first child's section (the QA teacher)
let staffUserPrior = "";
let sectionIn = ""; // seeded parent's first child's section
let subjectIn = { id: "", name: "" }; // assigned to the QA teacher
let subjectOther = { id: "", name: "" }; // same section, not assigned
let childIn: { id: string; name: string } | null = null;
let childOut: { id: string; name: string } | null = null;
let examDate = "";
let sessionId = "";
let examId = "";
let paperInId = "";
let paperOtherId = "";
let assignmentId = "";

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
const token = async (username: string, password = OWN, school = S) =>
  (await (await raw("POST", "/auth/login", { username, password }, "", school)).json())
    .access_token as string;
const sql = (statement: string) =>
  execSync(`${PSQL} -v ON_ERROR_STOP=1 -tA`, {
    input: `SET app.user_id = '00000000-0000-0000-0000-000000000000';\nSELECT set_config('app.tenant_id', id::text, false) FROM tenants WHERE slug = '${S}';\n${statement}`,
  }).toString();
const lastLine = (out: string) => out.trim().split("\n").pop()?.trim() ?? "";

// Pilot toggles, restored exactly afterwards (module rows and flag stage/pilot).
const MODULES = ["exams", "timetable", "diary", "announcements"];
const FLAGS: Record<string, string | null> = {
  exams_results: "exams",
  timetable: "timetable",
  daily_diary: "diary",
  announcements: "announcements",
  parent_pwa: null, // flag only, no module
};
function setPilot(flagKey: string, on: boolean) {
  const moduleKey = FLAGS[flagKey];
  if (on) {
    sql(
      `UPDATE feature_flags SET stage = 'pilot' WHERE key = '${flagKey}' AND stage = 'off';` +
        `INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, '${flagKey}' ON CONFLICT DO NOTHING;` +
        (moduleKey
          ? `INSERT INTO tenant_modules (tenant_id, module_key, enabled) SELECT current_setting('app.tenant_id')::uuid, '${moduleKey}', true ON CONFLICT (tenant_id, module_key) DO UPDATE SET enabled = true;`
          : ""),
    );
  } else {
    sql(`DELETE FROM feature_flag_tenants WHERE flag_key = '${flagKey}' AND tenant_id = current_setting('app.tenant_id')::uuid;`);
    restoreFlag(flagKey);
    if (moduleKey) restoreModule(moduleKey);
  }
}
function restoreFlag(flagKey: string) {
  const prior = flagPrior.get(flagKey);
  if (!prior) return;
  if (prior.pilot)
    sql(`INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, '${flagKey}' ON CONFLICT DO NOTHING;`);
  sql(
    `UPDATE feature_flags SET stage = '${prior.stage}' WHERE key = '${flagKey}'` +
      (prior.stage === "off" ? ` AND NOT EXISTS (SELECT 1 FROM feature_flag_tenants WHERE flag_key = '${flagKey}')` : "") +
      `;`,
  );
}
function restoreModule(moduleKey: string) {
  const prior = modulePrior.get(moduleKey);
  if (prior === undefined) return;
  if (prior === null)
    sql(`DELETE FROM tenant_modules WHERE module_key = '${moduleKey}' AND tenant_id = current_setting('app.tenant_id')::uuid;`);
  else
    sql(`UPDATE tenant_modules SET enabled = ${prior} WHERE module_key = '${moduleKey}' AND tenant_id = current_setting('app.tenant_id')::uuid;`);
}
const cleanup = () => {
  if (staffId)
    sql(`UPDATE staff SET user_id = ${staffUserPrior ? `'${staffUserPrior}'` : "NULL"} WHERE id = '${staffId}';`);
  sql(
    // Children first (FKs do not cascade); the seeded assignment goes too.
    `DELETE FROM exam_marks WHERE paper_id IN (SELECT p.id FROM exam_papers p JOIN exams e ON e.id = p.exam_id WHERE e.name LIKE 'QA-EX %');` +
      `DELETE FROM exam_papers WHERE exam_id IN (SELECT id FROM exams WHERE name LIKE 'QA-EX %');` +
      `DELETE FROM exam_grade_bands WHERE exam_id IN (SELECT id FROM exams WHERE name LIKE 'QA-EX %');` +
      `DELETE FROM exams WHERE tenant_id = current_setting('app.tenant_id')::uuid AND name LIKE 'QA-EX %';` +
      (assignmentId ? `DELETE FROM teaching_assignments WHERE id = '${assignmentId}';` : "") +
      (staffId && sectionIn && subjectIn.id
        ? `DELETE FROM teaching_assignments WHERE staff_id = '${staffId}' AND section_id = '${sectionIn}' AND subject_id = '${subjectIn.id}';`
        : "") +
      `DELETE FROM refresh_tokens WHERE user_id IN (SELECT id FROM users WHERE username = '${teacherUser}');` +
      `DELETE FROM user_roles WHERE user_id IN (SELECT id FROM users WHERE username = '${teacherUser}');` +
      `DELETE FROM users WHERE username = '${teacherUser}';`,
  );
};

test.beforeAll(async ({ playwright }) => {
  api = await playwright.request.newContext();
  admin = await token("admin", PW);
  for (const m of MODULES) {
    const prior = lastLine(sql(`SELECT enabled FROM tenant_modules WHERE module_key = '${m}';`));
    modulePrior.set(m, prior === "" ? null : prior === "t" || prior === "true");
  }
  for (const f of Object.keys(FLAGS)) {
    const stage = lastLine(sql(`SELECT stage FROM feature_flags WHERE key = '${f}';`));
    const pilot = lastLine(
      sql(`SELECT count(*) FROM feature_flag_tenants WHERE flag_key = '${f}' AND tenant_id = current_setting('app.tenant_id')::uuid;`),
    );
    flagPrior.set(f, { stage, pilot: pilot !== "0" && pilot !== "" });
    setPilot(f, false); // start from off, whatever a previous run left
  }
  cleanup();

  // The seeded parent's children decide the sections under test: papers go to
  // the first child's section only, so the sibling must never see this exam.
  const parent = await token("parent", PW);
  const children = (await call("GET", "/parent/children", undefined, parent)) as {
    id: string; first_name: string; last_name: string | null;
    class_name: string | null; section_name: string | null;
  }[];
  const enrolled = children.filter((c) => c.class_name && c.section_name);
  expect(enrolled.length, "seeded parent has two enrolled children").toBeGreaterThanOrEqual(2);
  const first = enrolled[0]!;
  const sibling = enrolled.find((c) => c.class_name !== first.class_name || c.section_name !== first.section_name);
  expect(sibling, "seeded parent has a child outside the first child's section").toBeTruthy();
  childIn = { id: first.id, name: [first.first_name, first.last_name].filter(Boolean).join(" ") };
  childOut = { id: sibling!.id, name: [sibling!.first_name, sibling!.last_name].filter(Boolean).join(" ") };

  const classes = (await call("GET", "/students/classes")) as {
    id: string; name: string; branch_id: string; subject_ids: string[];
  }[];
  const sections = (await call("GET", "/students/sections")) as {
    id: string; name: string; class_id: string; class_teacher_id: string | null;
  }[];
  const subjects = (await call("GET", "/students/subjects")) as { id: string; name: string }[];
  const cls = classes.find((c) => c.name === first.class_name)!;
  const section = sections.find((s) => s.class_id === cls.id && s.name === first.section_name)!;
  sectionIn = section.id;
  expect(section.class_teacher_id, "the first child's section has a class teacher").toBeTruthy();
  staffId = section.class_teacher_id!;
  staffUserPrior = lastLine(sql(`SELECT user_id FROM staff WHERE id = '${staffId}';`));
  expect(cls.subject_ids.length, "the class teaches at least two subjects").toBeGreaterThanOrEqual(2);
  subjectIn = subjects.find((s) => s.id === cls.subject_ids[0])!;
  subjectOther = subjects.find((s) => s.id === cls.subject_ids[1])!;

  // Paper date inside the current session (today when it fits).
  const sessions = (await call("GET", "/academic-sessions", undefined, await token("principal", PW))) as {
    id: string; starts_on: string; ends_on: string; is_current: boolean;
  }[];
  const current = sessions.find((s) => s.is_current) ?? sessions[0]!;
  sessionId = current.id;
  const today = new Date(Date.now() + 5 * 3600 * 1000).toISOString().slice(0, 10);
  examDate = today >= current.starts_on && today <= current.ends_on ? today : current.starts_on;

  const roles = (await call("GET", "/roles")) as { id: string; key: string }[];
  const user = await call("POST", "/users", { username: teacherUser, temporary_password: `${OWN}-temp` });
  await call("POST", `/users/${user.id}/roles`, {
    role_id: roles.find((r) => r.key === "teacher")!.id, branch_id: null,
  });
  await call("POST", "/auth/change-password",
    { current_password: `${OWN}-temp`, new_password: OWN }, await token(teacherUser, `${OWN}-temp`));
  await call("PATCH", `/students/staff/${staffId}`, { user_id: user.id });

  // Seed the teaching assignment: the QA teacher teaches subjectIn in the
  // first child's section (and nothing else). Clear any leftover first.
  sql(`DELETE FROM teaching_assignments WHERE section_id = '${sectionIn}' AND subject_id = '${subjectIn.id}';`);
  const assignment = await call("POST", "/students/teaching-assignments", {
    staff_id: staffId, section_id: sectionIn, subject_id: subjectIn.id,
  });
  assignmentId = assignment.id;
});

test.afterAll(async () => {
  try {
    cleanup();
  } finally {
    for (const f of Object.keys(FLAGS)) setPilot(f, false);
    await api.dispose();
  }
});

async function signIn(page: Page, username: string, password = PW) {
  await page.context().clearCookies();
  await page.goto(`/login?school=${S}`);
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/(parent|teacher|admin\/attendance)$/, { timeout: 30_000 });
}
const noSideScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), page.url()).toBe(true);
const pdfPages = (pdf: Buffer) => (pdf.toString("latin1").match(/\/Type\s*\/Page[^s]/g) ?? []).length;

test("flag off: APIs 403, no links, exam routes 404", async ({ page }) => {
  setPilot("exams_results", false);
  const principal = await token("principal", PW);
  const teacher = await token(teacherUser);
  const parent = await token("parent", PW);
  expect((await raw("GET", "/exams", undefined, principal)).status()).toBe(403);
  expect((await raw("GET", "/exams", undefined, teacher)).status()).toBe(403);
  expect((await raw("GET", `/parent/children/${childIn!.id}/exams`, undefined, parent)).status()).toBe(403);
  expect((await raw("GET", "/exams", undefined, "")).status()).toBe(401);

  await signIn(page, "principal");
  await page.goto("/home");
  await expect(page.getByRole("link", { name: "Exams & results" })).toHaveCount(0);
  await page.goto("/admin/exams");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });

  await signIn(page, teacherUser, OWN);
  await page.goto("/teacher/exams");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });

  await signIn(page, "parent");
  await page.goto("/parent");
  await expect(page.getByRole("link", { name: "Exams & results" })).toHaveCount(0);
  await expect(page.getByTestId("exams-card")).toHaveCount(0);
  await page.goto("/parent/exams");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
});

test("office creates the exam and a two-paper date sheet through the forms", async ({ page }) => {
  setPilot("exams_results", true);
  const principal = await token("principal", PW);
  await signIn(page, "principal");
  await page.goto("/admin/exams?new=1");
  await expect(page.getByRole("heading", { name: "Exams & results", exact: true })).toBeVisible({ timeout: 30_000 });
  await page.getByLabel("Exam name", { exact: true }).fill(EXAM_NAME);
  // Session picker is pre-set to the current session, bands pre-filled.
  await expect(page.getByLabel("Academic session", { exact: true })).not.toHaveValue("");
  await page.getByRole("button", { name: "Create exam" }).click();
  await expect(page.getByText("Saved.", { exact: true })).toBeVisible({ timeout: 30_000 });
  await noSideScroll(page);

  const exams = (await call("GET", "/exams", undefined, principal)) as {
    id: string; name: string; is_published: boolean; grade_bands: { min_percent: number; label: string }[];
  }[];
  const exam = exams.find((e) => e.name === EXAM_NAME);
  expect(exam, "exam saved").toBeTruthy();
  examId = exam!.id;
  expect(exam!.is_published).toBe(false);
  expect(exam!.grade_bands).toContainEqual({ min_percent: 90, label: "A+" });
  expect(exam!.grade_bands).toContainEqual({ min_percent: 0, label: "F" });

  const addPaper = async (subject: { id: string; name: string }, total: string, pass: string) => {
    await page.goto(`/admin/exams/${examId}?add=1`);
    const form = page.locator("form").filter({ has: page.getByLabel("Total marks", { exact: true }) }).last();
    await form.getByLabel("Section", { exact: true }).selectOption(sectionIn);
    await form.getByLabel("Subject", { exact: true }).selectOption(subject.id);
    await form.getByLabel("Exam date", { exact: true }).fill(examDate);
    await form.getByLabel("Starts", { exact: true }).fill("09:00");
    await form.getByLabel("Ends", { exact: true }).fill("11:00");
    await form.getByLabel("Total marks", { exact: true }).fill(total);
    await form.getByLabel("Pass marks", { exact: true }).fill(pass);
    await form.getByRole("button", { name: "Save paper" }).click();
    await expect(form.getByText("Saved.", { exact: true })).toBeVisible({ timeout: 30_000 });
    await noSideScroll(page);
  };
  await addPaper(subjectIn, "100", "33");
  await addPaper(subjectOther, "50", "17");

  const papers = (await call("GET", `/exams/${examId}/papers`, undefined, principal)) as {
    id: string; subject_id: string; section_id: string; total_marks: number;
  }[];
  expect(papers).toHaveLength(2);
  paperInId = papers.find((p) => p.subject_id === subjectIn.id)!.id;
  paperOtherId = papers.find((p) => p.subject_id === subjectOther.id)!.id;
  expect(papers.every((p) => p.section_id === sectionIn)).toBe(true);

  // The same section+subject again is a duplicate (409 at the API).
  const dup = await raw("POST", `/exams/${examId}/papers`, {
    section_id: sectionIn, subject_id: subjectIn.id, exam_date: examDate,
    start_time: "12:00", end_time: "13:00", total_marks: 100, pass_marks: 33,
  }, principal);
  expect(dup.status()).toBe(409);

  await page.goto(`/admin/exams/${examId}`);
  await expect(page.getByRole("heading", { name: EXAM_NAME })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("paper-row")).toHaveCount(2);
  await expect(page.getByText("Not published", { exact: true }).first()).toBeVisible();
  await noSideScroll(page);
});

test("office marks: over-total refused in plain words, then bulk save with one absent", async ({ page }) => {
  const principal = await token("principal", PW);
  const sheet = await call("GET", `/exams/${examId}/papers/${paperInId}/marks`, undefined, principal);
  const entries = sheet.entries as { enrollment_id: string; student_id: string; student_name: string }[];
  expect(entries.length).toBeGreaterThanOrEqual(3);
  expect(entries.some((e) => e.student_id === childIn!.id)).toBe(true);

  await signIn(page, "principal");
  await page.goto(`/admin/exams/${examId}/marks/${paperInId}`);
  await expect(page.getByTestId("marks-row")).toHaveCount(entries.length, { timeout: 30_000 });
  await noSideScroll(page);

  // 101 out of 100 refuses the whole save; nothing reaches the API.
  await page.getByLabel(`Marks for ${childIn!.name} (out of 100)`, { exact: true }).fill("101");
  await page.getByRole("button", { name: "Save marks" }).click();
  await expect(page.getByText("Marks must be between 0 and 100 for every student. Nothing was saved."))
    .toBeVisible({ timeout: 30_000 });
  const untouched = await call("GET", `/exams/${examId}/papers/${paperInId}/marks`, undefined, principal);
  expect(untouched.entries.every((e: { obtained_marks: number | null }) => e.obtained_marks === null)).toBe(true);

  // Child 90, one classmate absent, everyone else 50.
  const absent = entries.find((e) => e.student_id !== childIn!.id)!;
  for (const entry of entries) {
    if (entry.student_id === childIn!.id)
      await page.getByLabel(`Marks for ${entry.student_name} (out of 100)`, { exact: true }).fill("90");
    else if (entry.enrollment_id === absent.enrollment_id)
      await page.getByLabel(`${entry.student_name} was absent`, { exact: true }).check();
    else
      await page.getByLabel(`Marks for ${entry.student_name} (out of 100)`, { exact: true }).fill("50");
  }
  await page.getByRole("button", { name: "Save marks" }).click();
  await expect(page.getByText("Saved.", { exact: true })).toBeVisible({ timeout: 30_000 });

  const saved = await call("GET", `/exams/${examId}/papers/${paperInId}/marks`, undefined, principal);
  const byStudent = new Map<string, { obtained_marks: number | null }>(saved.entries.map((e: { student_id: string; obtained_marks: number | null }) => [e.student_id, e]));
  expect(byStudent.get(childIn!.id)!.obtained_marks).toBe(90);
  const absentRow = saved.entries.find((e: { enrollment_id: string }) => e.enrollment_id === absent.enrollment_id);
  expect(absentRow.is_absent).toBe(true);
  expect(absentRow.obtained_marks).toBeNull();

  // Second paper at the API: child 45/50, everyone else 25 (absent stays absent).
  const sheet2 = await call("GET", `/exams/${examId}/papers/${paperOtherId}/marks`, undefined, principal);
  await call("PUT", `/exams/${examId}/papers/${paperOtherId}/marks`, {
    entries: sheet2.entries.map((e: { enrollment_id: string; student_id: string }) => ({
      enrollment_id: e.enrollment_id,
      obtained_marks: e.enrollment_id === absent.enrollment_id ? null : e.student_id === childIn!.id ? 45 : 25,
      is_absent: e.enrollment_id === absent.enrollment_id,
    })),
    expected_entries: sheet2.entries.map(
      (e: { enrollment_id: string; obtained_marks: number | null; is_absent: boolean }) => ({
        enrollment_id: e.enrollment_id,
        obtained_marks: e.obtained_marks,
        is_absent: e.is_absent,
      }),
    ),
  }, principal);
});

test("teacher marks are scoped to the assigned paper", async ({ page }) => {
  const teacher = await token(teacherUser);
  const papers = (await call("GET", `/exams/${examId}/papers`, undefined, teacher)) as { id: string }[];
  expect(papers.map((p) => p.id)).toEqual([paperInId]);
  expect((await raw("GET", `/exams/${examId}/papers/${paperOtherId}/marks`, undefined, teacher)).status()).toBe(404);
  const sheet = await call("GET", `/exams/${examId}/papers/${paperInId}/marks`, undefined, teacher);
  expect((await raw("PUT", `/exams/${examId}/papers/${paperOtherId}/marks`, {
    entries: [{ enrollment_id: sheet.entries[0].enrollment_id, obtained_marks: 10, is_absent: false }],
    expected_entries: [{ enrollment_id: sheet.entries[0].enrollment_id, obtained_marks: null, is_absent: false }],
  }, teacher)).status()).toBe(404);
  // Creating exams/papers is office work.
  expect((await raw("POST", "/exams", {
    name: `${EXAM_NAME} teacher`, session_id: sessionId,
  }, teacher)).status()).toBe(403);

  await signIn(page, teacherUser, OWN);
  await page.goto(`/teacher/exams/${examId}`);
  await expect(page.getByRole("heading", { name: EXAM_NAME })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("paper-row")).toHaveCount(1);
  await expect(page.getByTestId("paper-row").first()).toContainText(subjectIn.name);
  await expect(page.getByText(subjectOther.name, { exact: false })).toHaveCount(0);
  await noSideScroll(page);

  // The teacher corrects their own paper: child 90 -> 92.
  await page.getByRole("link", { name: "Enter marks" }).click();
  await expect(page.getByTestId("marks-row").first()).toBeVisible({ timeout: 30_000 });
  await page.getByLabel(`Marks for ${childIn!.name} (out of 100)`, { exact: true }).fill("92");
  await page.getByRole("button", { name: "Save marks" }).click();
  await expect(page.getByText("Saved.", { exact: true })).toBeVisible({ timeout: 30_000 });
  const after = await call("GET", `/exams/${examId}/papers/${paperInId}/marks`, undefined, teacher);
  expect(after.entries.find((e: { student_id: string }) => e.student_id === childIn!.id).obtained_marks).toBe(92);
});

test("parent sees nothing before publish; office print is a preview", async ({ page }) => {
  const parent = await token("parent", PW);
  const list = (await call("GET", `/parent/children/${childIn!.id}/exams`, undefined, parent)) as { exam_id: string }[];
  expect(list.map((e) => e.exam_id)).not.toContain(examId);
  expect((await raw("GET", `/parent/children/${childIn!.id}/exams/${examId}/result-card`, undefined, parent)).status()).toBe(404);
  expect((await raw("GET", `/parent/children/${childIn!.id}/exams/${examId}/roll-slip`, undefined, parent)).status()).toBe(404);

  await signIn(page, "parent");
  await page.goto(`/parent/exams?child=${childIn!.id}`);
  await expect(page.getByText(EXAM_NAME, { exact: false })).toHaveCount(0, { timeout: 30_000 });
  await noSideScroll(page);

  // Office preview print: banner on screen, one A4 portrait page on paper.
  await signIn(page, "principal");
  await page.goto(`/admin/exams/${examId}/print/result-card?student=${childIn!.id}`);
  const sheetEl = page.getByTestId("result-card-sheet");
  await expect(sheetEl).toBeVisible({ timeout: 30_000 });
  await expect(sheetEl.getByText("Preview — not published yet")).toBeVisible();
  await expect(sheetEl.getByText(childIn!.name, { exact: false })).toBeVisible();
  await expect(sheetEl.getByText(subjectIn.name, { exact: false })).toBeVisible();
  await noSideScroll(page);
  await page.emulateMedia({ media: "print" });
  expect(pdfPages(await page.pdf({ format: "A4", printBackground: true })), "result card PDF pages").toBe(1);
  await page.emulateMedia({ media: "screen" });

  await page.goto(`/admin/exams/${examId}/print/roll-slip?student=${childIn!.id}`);
  const slip = page.getByTestId("roll-slip-sheet");
  await expect(slip).toBeVisible({ timeout: 30_000 });
  await expect(slip.getByText(childIn!.name, { exact: false })).toBeVisible();
  await expect(slip.getByText(subjectOther.name, { exact: false })).toBeVisible();
  await noSideScroll(page);
  await page.emulateMedia({ media: "print" });
  expect(pdfPages(await page.pdf({ format: "A4", printBackground: true })), "roll slip PDF pages").toBe(1);
  await page.emulateMedia({ media: "screen" });
});

test("publish locks edits and parents see only their own child's result", async ({ page }) => {
  const principal = await token("principal", PW);
  await signIn(page, "principal");
  await page.goto(`/admin/exams/${examId}`);
  await page.getByRole("button", { name: "Publish results" }).click();
  await page.getByRole("button", { name: "Tap again to confirm" }).click();
  await expect(page.getByText("This exam is published, so the date sheet and marks are locked.", { exact: false }))
    .toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("link", { name: "Add paper" })).toHaveCount(0);
  await noSideScroll(page);

  // Locked at the API too: marks, papers and exam edits all refuse.
  const sheet = await call("GET", `/exams/${examId}/papers/${paperInId}/marks`, undefined, principal);
  expect((await raw("PUT", `/exams/${examId}/papers/${paperInId}/marks`, {
    entries: [{ enrollment_id: sheet.entries[0].enrollment_id, obtained_marks: 1, is_absent: false }],
    expected_entries: [{
      enrollment_id: sheet.entries[0].enrollment_id,
      obtained_marks: sheet.entries[0].obtained_marks,
      is_absent: sheet.entries[0].is_absent,
    }],
  }, principal)).status()).toBe(409);
  expect((await raw("POST", `/exams/${examId}/papers`, {
    section_id: sectionIn, subject_id: subjectIn.id, exam_date: examDate,
    start_time: "12:00", end_time: "13:00", total_marks: 100, pass_marks: 33,
  }, principal)).status()).toBe(409);
  expect((await raw("DELETE", `/exams/${examId}`, undefined, principal)).status()).toBe(409);

  // Marks sheet is read-only in the UI.
  await page.goto(`/admin/exams/${examId}/marks/${paperInId}`);
  await expect(page.getByText("This exam is published, so marks are locked.", { exact: false }))
    .toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Save marks" })).toHaveCount(0);
  await expect(page.getByLabel(`Marks for ${childIn!.name} (out of 100)`, { exact: true })).toBeDisabled();

  // Section results: child 92 + 45 = 137/150, 91.33%, A+, 1st.
  const results = await call("GET", `/exams/${examId}/sections/${sectionIn}/results`, undefined, principal);
  const mine = results.students.find((s: { student_id: string }) => s.student_id === childIn!.id);
  expect(mine.obtained_marks).toBe(137);
  expect(mine.total_marks).toBe(150);
  expect(mine.percentage).toBe(91.33);
  expect(mine.grade).toBe("A+");
  expect(mine.position).toBe(1);
  expect(mine.all_passed).toBe(true);
  expect(mine.marks_complete).toBe(true);

  const parent = await token("parent", PW);
  const list = (await call("GET", `/parent/children/${childIn!.id}/exams`, undefined, parent)) as {
    exam_id: string; obtained_marks: number; grade: string; position: number;
  }[];
  const summary = list.find((e) => e.exam_id === examId);
  expect(summary, "parent list has the published exam").toBeTruthy();
  expect(summary!.obtained_marks).toBe(137);
  expect(summary!.grade).toBe("A+");
  expect(summary!.position).toBe(1);
  const card = await call("GET", `/parent/children/${childIn!.id}/exams/${examId}/result-card`, undefined, parent);
  expect(card.subjects).toHaveLength(2);
  expect(JSON.stringify(card)).not.toContain("staff_id");
  // The sibling's section has no papers in this exam: nothing for them.
  const siblingList = (await call("GET", `/parent/children/${childOut!.id}/exams`, undefined, parent)) as { exam_id: string }[];
  expect(siblingList.map((e) => e.exam_id)).not.toContain(examId);
  // Parents cannot read the office list or write marks.
  expect((await raw("GET", "/exams", undefined, parent)).status()).toBe(403);

  await signIn(page, "parent");
  await page.goto(`/parent?child=${childIn!.id}`);
  await expect(page.getByTestId("exams-card")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("exams-card").getByText(EXAM_NAME, { exact: false })).toBeVisible();
  await noSideScroll(page);
  await page.goto(`/parent/exams?child=${childIn!.id}`);
  await expect(page.getByTestId("parent-exam-card").filter({ hasText: EXAM_NAME })).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("parent-exam-card").filter({ hasText: EXAM_NAME }).click();
  await expect(page.getByRole("heading", { name: EXAM_NAME })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("parent-subject-row")).toHaveCount(2);
  await expect(page.getByText("92 / 100")).toBeVisible();
  await expect(page.getByText("45 / 50")).toBeVisible();
  await noSideScroll(page);

  // Parent print pages: no preview banner, one A4 portrait page each.
  await page.getByRole("link", { name: "Print result card" }).click();
  const cardSheet = page.getByTestId("result-card-sheet");
  await expect(cardSheet).toBeVisible({ timeout: 30_000 });
  await expect(cardSheet.getByText("Preview — not published yet")).toHaveCount(0);
  await expect(cardSheet.getByText(childIn!.name, { exact: false })).toBeVisible();
  await noSideScroll(page);
  await page.emulateMedia({ media: "print" });
  expect(pdfPages(await page.pdf({ format: "A4", printBackground: true })), "parent card PDF pages").toBe(1);
  await page.emulateMedia({ media: "screen" });

  await page.goto(`/parent/exams/${examId}/print/roll-slip?child=${childIn!.id}`);
  const slip = page.getByTestId("roll-slip-sheet");
  await expect(slip).toBeVisible({ timeout: 30_000 });
  await expect(slip.getByText(childIn!.name, { exact: false })).toBeVisible();
  await noSideScroll(page);
  await page.emulateMedia({ media: "print" });
  expect(pdfPages(await page.pdf({ format: "A4", printBackground: true })), "parent slip PDF pages").toBe(1);
  await page.emulateMedia({ media: "screen" });
});

test("mobile: 8-tab parent bottom bar keeps every label whole at 360px", async ({ page }) => {
  setPilot("announcements", true);
  setPilot("daily_diary", true);
  setPilot("timetable", true);
  setPilot("parent_pwa", true);
  try {
    await signIn(page, "parent");
    await page.goto(`/parent?child=${childIn!.id}`);
    const nav = page.getByTestId("parent-bottom-nav");
    await expect(nav).toBeVisible({ timeout: 30_000 });
    await expect(nav.getByRole("link")).toHaveCount(8);
    const measured = await nav.evaluate((el) =>
      [...el.querySelectorAll("a")].map((a) => {
        const span = a.querySelector("span:last-child") as HTMLElement;
        const box = a.getBoundingClientRect();
        return {
          text: span.textContent?.trim(),
          whole: span.scrollWidth <= span.clientWidth,
          width: box.width,
          height: box.height,
        };
      }),
    );
    expect(measured.map((m) => m.text)).toEqual(
      ["Home", "Present", "Fees", "Notices", "Diary", "Timetable", "Results", "More"],
    );
    for (const m of measured) {
      expect(m.whole, `label ${m.text} whole`).toBe(true);
      expect(m.height >= 44, `tab ${m.text} ≥44px tall`).toBe(true);
    }
    await noSideScroll(page);
    await nav.getByRole("link", { name: "Exams & results", exact: true }).click();
    await expect(page).toHaveURL(/\/parent\/exams/, { timeout: 30_000 });
    await expect(nav.getByRole("link", { name: "Exams & results", exact: true })).toHaveAttribute("aria-current", "page");
    await noSideScroll(page);
  } finally {
    setPilot("announcements", false);
    setPilot("daily_diary", false);
    setPilot("timetable", false);
    setPilot("parent_pwa", false);
  }
});

test("unpublish hides it from parents again; flag off hides everything", async ({ page }) => {
  const principal = await token("principal", PW);
  const parent = await token("parent", PW);
  // Still published: the sibling sat no papers in this exam, so their direct
  // result-card / roll-slip URLs must 404 exactly like the list hides it.
  expect((await raw("GET", `/parent/children/${childOut!.id}/exams/${examId}/result-card`, undefined, parent)).status()).toBe(404);
  expect((await raw("GET", `/parent/children/${childOut!.id}/exams/${examId}/roll-slip`, undefined, parent)).status()).toBe(404);
  await call("POST", `/exams/${examId}/unpublish`, undefined, principal);
  const list = (await call("GET", `/parent/children/${childIn!.id}/exams`, undefined, parent)) as { exam_id: string }[];
  expect(list.map((e) => e.exam_id)).not.toContain(examId);
  expect((await raw("GET", `/parent/children/${childIn!.id}/exams/${examId}/result-card`, undefined, parent)).status()).toBe(404);
  // Unpublished again, the office can delete it (cleanup does the rest).
  await call("DELETE", `/exams/${examId}`, undefined, principal);
  examId = "";

  setPilot("exams_results", false);
  expect((await raw("GET", "/exams", undefined, principal)).status()).toBe(403);
  expect((await raw("GET", `/parent/children/${childIn!.id}/exams`, undefined, parent)).status()).toBe(403);

  await signIn(page, "principal");
  await page.goto("/home");
  await expect(page.getByRole("link", { name: "Exams & results" })).toHaveCount(0);
  await page.goto("/admin/exams");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });

  await signIn(page, "parent");
  await page.goto("/parent/exams");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
});
