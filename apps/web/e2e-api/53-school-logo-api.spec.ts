import { execSync } from "node:child_process";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// School logo/monogram: with no logo the initials monogram shows on the login
// page and in Settings → Branding & colours; uploading an SVG logo there puts
// it on the login page, the portal header, the PWA manifest/icons and the
// printed result card; removing it brings the monogram back. The legacy
// logo_key and the exams module/flag state are restored afterwards, and the
// QA exam is deleted: throwaway database only (QA_PSQL, as in 51/52).

const PW = "fss-dev-pass-2026";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PSQL = process.env.QA_PSQL ?? "";
const S = "al-noor";
const RUN = Date.now().toString(36);
const EXAM_NAME = `QA-LOGO Exam ${RUN}`;
const SHOTS = process.env.LOGO_SHOTS ?? "";
const SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256">' +
  '<rect x="8" y="8" width="240" height="240" rx="48" fill="#7C3AED"/>' +
  '<circle cx="128" cy="128" r="70" fill="#ffffff"/>' +
  '<text x="128" y="150" font-size="64" font-family="sans-serif" font-weight="bold" ' +
  'fill="#7C3AED" text-anchor="middle">AN</text></svg>';

test.skip(!PSQL, "needs a throwaway database (QA_PSQL set)");
test.describe.configure({ mode: "serial", timeout: 180_000 });

let api: APIRequestContext;
let admin = "";
let legacyLogo = "";
let modulePrior: boolean | null = null;
let flagPrior = { stage: "off", pilot: false };
let examId = "";
let studentId = "";

async function raw(method: string, path: string, data?: unknown, token = admin) {
  return api.fetch(`${API}/api/v1${path}`, {
    method,
    data,
    headers: { "X-Tenant": S, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
}
async function call(method: string, path: string, data?: unknown, token = admin) {
  const res = await raw(method, path, data, token);
  expect(res.ok(), `${method} ${path}: ${res.status()} ${await res.text()}`).toBe(true);
  return res.status() === 204 ? null : res.json();
}
const token = async (username: string, password = PW) =>
  (await (await raw("POST", "/auth/login", { username, password }, "")).json()).access_token as string;
const sql = (statement: string) =>
  execSync(`${PSQL} -v ON_ERROR_STOP=1 -tA`, {
    input: `SET app.user_id = '00000000-0000-0000-0000-000000000000';\nSELECT set_config('app.tenant_id', id::text, false) FROM tenants WHERE slug = '${S}';\n${statement}`,
  }).toString();
const lastLine = (out: string) => out.trim().split("\n").pop()?.trim() ?? "";

function setExamsPilot(on: boolean) {
  if (on) {
    sql(
      `UPDATE feature_flags SET stage = 'pilot' WHERE key = 'exams_results' AND stage = 'off';` +
        `INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, 'exams_results' ON CONFLICT DO NOTHING;` +
        `INSERT INTO tenant_modules (tenant_id, module_key, enabled) SELECT current_setting('app.tenant_id')::uuid, 'exams', true ON CONFLICT (tenant_id, module_key) DO UPDATE SET enabled = true;`,
    );
  } else {
    sql(`DELETE FROM feature_flag_tenants WHERE flag_key = 'exams_results' AND tenant_id = current_setting('app.tenant_id')::uuid;`);
    if (flagPrior.pilot)
      sql(`INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, 'exams_results' ON CONFLICT DO NOTHING;`);
    sql(
      `UPDATE feature_flags SET stage = '${flagPrior.stage}' WHERE key = 'exams_results'` +
        (flagPrior.stage === "off"
          ? ` AND NOT EXISTS (SELECT 1 FROM feature_flag_tenants WHERE flag_key = 'exams_results')`
          : "") +
        `;`,
    );
    if (modulePrior === null)
      sql(`DELETE FROM tenant_modules WHERE module_key = 'exams' AND tenant_id = current_setting('app.tenant_id')::uuid;`);
    else
      sql(`UPDATE tenant_modules SET enabled = ${modulePrior} WHERE module_key = 'exams' AND tenant_id = current_setting('app.tenant_id')::uuid;`);
  }
}

const cleanup = () => {
  sql(
    `DELETE FROM exam_marks WHERE paper_id IN (SELECT p.id FROM exam_papers p JOIN exams e ON e.id = p.exam_id WHERE e.name LIKE 'QA-LOGO %');` +
      `DELETE FROM exam_papers WHERE exam_id IN (SELECT id FROM exams WHERE name LIKE 'QA-LOGO %');` +
      `DELETE FROM exam_grade_bands WHERE exam_id IN (SELECT id FROM exams WHERE name LIKE 'QA-LOGO %');` +
      `DELETE FROM exams WHERE tenant_id = current_setting('app.tenant_id')::uuid AND name LIKE 'QA-LOGO %';` +
      `DELETE FROM tenant_logo WHERE tenant_id = current_setting('app.tenant_id')::uuid;` +
      `UPDATE tenant_branding SET logo_key = ${legacyLogo ? `'${legacyLogo}'` : "NULL"} WHERE tenant_id = current_setting('app.tenant_id')::uuid;`,
  );
};

test.beforeAll(async ({ playwright }) => {
  api = await playwright.request.newContext();
  admin = await token("admin");
  const branding = await call("GET", "/tenant/branding");
  legacyLogo = branding.has_logo ? "" : (branding.logo_url ?? "");
  const prior = lastLine(sql(`SELECT enabled FROM tenant_modules WHERE module_key = 'exams';`));
  modulePrior = prior === "" ? null : prior === "t" || prior === "true";
  flagPrior = {
    stage: lastLine(sql(`SELECT stage FROM feature_flags WHERE key = 'exams_results';`)),
    pilot:
      lastLine(
        sql(`SELECT count(*) FROM feature_flag_tenants WHERE flag_key = 'exams_results' AND tenant_id = current_setting('app.tenant_id')::uuid;`),
      ) !== "0",
  };
  cleanup(); // no uploaded logo, legacy path restored, then cleared for the monogram state
  sql(`UPDATE tenant_branding SET logo_key = NULL WHERE tenant_id = current_setting('app.tenant_id')::uuid;`);
});

test.afterAll(async () => {
  try {
    cleanup();
  } finally {
    setExamsPilot(false);
    await api.dispose();
  }
});

async function signIn(page: Page, username = "admin") {
  await page.context().clearCookies();
  await page.goto(`/login?school=${S}`);
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(PW);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/admin\/attendance$/, { timeout: 30_000 });
}
const noSideScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), page.url()).toBe(true);
async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}

test("no logo: monogram on login + settings, manifest icons are the monogram", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.context().clearCookies();
  await page.goto(`/login?school=${S}`);
  await expect(page.getByTestId("school-monogram")).toHaveText("AN");
  await shot(page, "01-login-monogram-desktop");

  const manifest = await (await page.request.get(`/manifest/${S}`)).json();
  expect(manifest.icons.some((i: { src: string }) => i.src.includes("/icon/512"))).toBe(true);
  expect(manifest.icons.some((i: { src: string }) => i.src.startsWith("/branding/logo"))).toBe(false);
  const icon = await page.request.get(`/manifest/${S}/icon/192`);
  expect(icon.headers()["content-type"]).toContain("image/png");

  await signIn(page);
  await page.goto("/admin/settings/branding");
  await expect(page.getByText("No logo yet: initials are showing.")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("school-monogram").first()).toHaveText("AN");
  await shot(page, "02-branding-monogram-desktop");
  await page.setViewportSize({ width: 360, height: 800 });
  await page.reload();
  await expect(page.getByText("School logo", { exact: true })).toBeVisible({ timeout: 30_000 });
  await noSideScroll(page);
  await shot(page, "03-branding-monogram-360");
});

test("upload in settings: logo on login, header, manifest and result card", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  await page.goto("/admin/settings/branding");
  await page.getByLabel("School logo", { exact: true }).setInputFiles({
    name: "logo.svg",
    mimeType: "image/svg+xml",
    buffer: Buffer.from(SVG),
  });
  await page.getByRole("button", { name: "Upload logo" }).click();
  await expect(page.getByText("Logo saved.")).toBeVisible({ timeout: 30_000 });
  await page.reload();
  await expect(page.getByRole("button", { name: "Replace logo" })).toBeVisible({ timeout: 30_000 });
  await shot(page, "04-branding-upload-desktop");
  await page.setViewportSize({ width: 360, height: 800 });
  await page.reload();
  await noSideScroll(page);
  await shot(page, "05-branding-upload-360");
  await page.setViewportSize({ width: 1280, height: 900 });

  // Public bytes + manifest carry the uploaded logo with its real type.
  const shell = await call("GET", "/tenant", undefined, "");
  expect(shell.logo_url).toMatch(/^\/branding\/logo\?v=/);
  expect(shell.logo_content_type).toBe("image/svg+xml");
  const manifest = await (await page.request.get(`/manifest/${S}`)).json();
  expect(manifest.icons[0]).toMatchObject({ type: "image/svg+xml" });
  expect(manifest.icons[0].src).toMatch(/^\/branding\/logo/);

  await page.context().clearCookies();
  await page.goto(`/login?school=${S}`);
  await expect(page.locator('img[src^="/branding/logo"]')).toBeVisible({ timeout: 30_000 });
  await shot(page, "06-login-logo-desktop");

  // Result card print sheet carries the logo.
  setExamsPilot(true);
  const principal = await token("principal");
  const sessions = await call("GET", "/academic-sessions", undefined, principal);
  const session = sessions.find((x: { is_current: boolean }) => x.is_current) ?? sessions[0];
  const exam = await call("POST", "/exams", { name: EXAM_NAME, session_id: session.id }, principal);
  examId = exam.id;
  const classes = await call("GET", "/students/classes");
  const sections = await call("GET", "/students/sections");
  const subjects = await call("GET", "/students/subjects");
  const cls = classes.find((c: { subject_ids: string[] }) => c.subject_ids.length > 0);
  const section = sections.find((x: { class_id: string }) => x.class_id === cls.id);
  const today = new Date(Date.now() + 5 * 3600 * 1000).toISOString().slice(0, 10);
  const date = today >= session.starts_on && today <= session.ends_on ? today : session.starts_on;
  const paper = await call(
    "POST",
    `/exams/${examId}/papers`,
    {
      section_id: section.id,
      subject_id: cls.subject_ids[0],
      exam_date: date,
      start_time: "09:00",
      end_time: "11:00",
      total_marks: 100,
      pass_marks: 33,
    },
    principal,
  );
  const sheet = await call("GET", `/exams/${examId}/papers/${paper.id}/marks`, undefined, principal);
  expect(sheet.entries.length).toBeGreaterThan(0);
  studentId = sheet.entries[0].student_id;
  await call(
    "PUT",
    `/exams/${examId}/papers/${paper.id}/marks`,
    {
      entries: sheet.entries.map((e: { enrollment_id: string }) => ({ enrollment_id: e.enrollment_id, obtained_marks: 80, is_absent: false })),
      expected_entries: sheet.entries.map(
        (e: { enrollment_id: string; obtained_marks: number | null; is_absent: boolean }) => ({
          enrollment_id: e.enrollment_id,
          obtained_marks: e.obtained_marks,
          is_absent: e.is_absent,
        }),
      ),
    },
    principal,
  );
  expect(subjects.length).toBeGreaterThan(0);

  await signIn(page, "principal");
  await page.goto(`/admin/exams/${examId}/print/result-card?student=${studentId}`);
  const card = page.getByTestId("result-card-sheet");
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(card.locator('img[src^="/branding/logo"]')).toBeVisible();
  await shot(page, "07-result-card-logo-desktop");
  await page.setViewportSize({ width: 360, height: 800 });
  await page.reload();
  await expect(page.getByTestId("result-card-sheet")).toBeVisible({ timeout: 30_000 });
  await noSideScroll(page);
  await shot(page, "08-result-card-logo-360");
});

test("remove in settings: monogram returns, public logo is gone", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page);
  await page.goto("/admin/settings/branding");
  await page.getByRole("button", { name: "Remove logo" }).click();
  await expect(page.getByText("Logo removed. Your initials will show instead.")).toBeVisible({ timeout: 30_000 });
  const gone = await raw("GET", "/tenant/logo", undefined, "");
  expect(gone.status()).toBe(404);
  await page.context().clearCookies();
  await page.goto(`/login?school=${S}`);
  await expect(page.getByTestId("school-monogram")).toHaveText("AN");
});
