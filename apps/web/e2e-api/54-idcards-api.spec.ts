import { execSync } from "node:child_process";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// Phase 2: ID cards + QR gate (module idcards + flag id_cards_qr, pilot
// al-noor) at 360px: flag off = APIs 403, no links, routes 404; pilot on =
// principal issues one student card through the search picker (print sheet +
// QR + manual code shown once, A4 PDF), bulk-issues a section (already-carded
// student skipped) and a branch's staff, gate-scans by typed code (present,
// duplicate, exit), regenerates (old code refused plainly, new code works),
// revokes a staff card (scan refused), an offline gate scan fails plainly and
// records nothing, the teacher (scan only: no card list/scan log, branches
// from the scan pickers) and a custom all-branches scan-only gate role scan
// at the gate and the camera falls back plainly, the scan log filters, the
// accountant gets no
// access, flag off hides everything again.
// Turns the module/flag on/off on al-noor and creates QA cards/scans (all
// deleted afterwards): throwaway database only. QA_PSQL = a psql command, as
// in 52-payroll-api.spec.ts.

const PW = "fss-dev-pass-2026";
const OWN = "Idcards-own-pass-77!";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PSQL = process.env.QA_PSQL ?? "";
const S = "al-noor";
const RUN = Date.now().toString(36);
const teacherUser = `id-t-${RUN}`;
const gateUser = `id-g-${RUN}`;
const CODE_RE = /[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{2}/;

test.skip(!PSQL, "needs a throwaway database (QA_PSQL set)");
test.describe.configure({ mode: "serial", timeout: 240_000 });

let api: APIRequestContext;
let admin = "";
let modulePrior: boolean | null = null; // null = no tenant_modules row before
let flagPrior = { stage: "off", pilot: false };
let student = { id: "", name: "", admission_no: "", branch_id: "", section_id: "" };
let branchId = "";
let studentCode = ""; // the current manual code of the student's card
let staffName = "";
let staffCode = "";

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

function setPilot(on: boolean) {
  if (on) {
    sql(
      `UPDATE feature_flags SET stage = 'pilot' WHERE key = 'id_cards_qr' AND stage = 'off';` +
        `INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, 'id_cards_qr' ON CONFLICT DO NOTHING;` +
        `INSERT INTO tenant_modules (tenant_id, module_key, enabled) SELECT current_setting('app.tenant_id')::uuid, 'idcards', true ON CONFLICT (tenant_id, module_key) DO UPDATE SET enabled = true;`,
    );
  } else {
    sql(
      `DELETE FROM feature_flag_tenants WHERE flag_key = 'id_cards_qr' AND tenant_id = current_setting('app.tenant_id')::uuid;`,
    );
    if (flagPrior.pilot)
      sql(
        `INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, 'id_cards_qr' ON CONFLICT DO NOTHING;`,
      );
    sql(
      `UPDATE feature_flags SET stage = '${flagPrior.stage}' WHERE key = 'id_cards_qr'` +
        (flagPrior.stage === "off"
          ? ` AND NOT EXISTS (SELECT 1 FROM feature_flag_tenants WHERE flag_key = 'id_cards_qr')`
          : "") +
        `;`,
    );
    if (modulePrior === null)
      sql(
        `DELETE FROM tenant_modules WHERE module_key = 'idcards' AND tenant_id = current_setting('app.tenant_id')::uuid;`,
      );
    else
      sql(
        `UPDATE tenant_modules SET enabled = ${modulePrior} WHERE module_key = 'idcards' AND tenant_id = current_setting('app.tenant_id')::uuid;`,
      );
  }
}

const cleanup = () => {
  sql(
    // Children first (FKs do not cascade). Cards/scans on the pilot school are
    // this spec's QA rows (the feature ships flag-off); QR attendance today
    // for the scanned people goes too.
    `DELETE FROM qr_scan_log;` +
      `DELETE FROM id_cards;` +
      `DELETE FROM attendance_alerts WHERE date = (now() AT TIME ZONE 'Asia/Karachi')::date;` +
      `DELETE FROM student_attendance WHERE source = 'qr' AND date = (now() AT TIME ZONE 'Asia/Karachi')::date;` +
      `DELETE FROM staff_attendance WHERE source = 'qr' AND date = (now() AT TIME ZONE 'Asia/Karachi')::date;` +
      `DELETE FROM refresh_tokens WHERE user_id IN (SELECT id FROM users WHERE username LIKE 'id-t-%' OR username LIKE 'id-g-%');` +
      `DELETE FROM user_roles WHERE user_id IN (SELECT id FROM users WHERE username LIKE 'id-t-%' OR username LIKE 'id-g-%');` +
      `DELETE FROM users WHERE username LIKE 'id-t-%' OR username LIKE 'id-g-%';` +
      `DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE key LIKE 'id_gate_%');` +
      `DELETE FROM roles WHERE key LIKE 'id_gate_%';`,
  );
};

test.beforeAll(async ({ playwright }) => {
  api = await playwright.request.newContext();
  admin = await token("admin", PW);
  const prior = lastLine(sql(`SELECT enabled FROM tenant_modules WHERE module_key = 'idcards';`));
  modulePrior = prior === "" ? null : prior === "t" || prior === "true";
  flagPrior = {
    stage: lastLine(sql(`SELECT stage FROM feature_flags WHERE key = 'id_cards_qr';`)),
    pilot:
      lastLine(
        sql(
          `SELECT count(*) FROM feature_flag_tenants WHERE flag_key = 'id_cards_qr' AND tenant_id = current_setting('app.tenant_id')::uuid;`,
        ),
      ) !== "0",
  };
  setPilot(false); // start from off, whatever a previous run left
  cleanup();

  const students = (await call("GET", "/students?status=active&page_size=50")) as {
    items: {
      id: string;
      first_name: string;
      last_name: string | null;
      admission_no: string;
      branch_id: string;
      section_id: string | null;
    }[];
  };
  const first = students.items.find((s) => s.section_id);
  expect(first, "seeded school has an enrolled active student").toBeTruthy();
  student = {
    id: first!.id,
    name: [first!.first_name, first!.last_name].filter(Boolean).join(" "),
    admission_no: first!.admission_no,
    branch_id: first!.branch_id,
    section_id: first!.section_id!,
  };
  branchId = student.branch_id;

  const roles = (await call("GET", "/roles")) as { id: string; key: string }[];
  const user = await call("POST", "/users", { username: teacherUser, temporary_password: `${OWN}-temp` });
  await call("POST", `/users/${user.id}/roles`, {
    role_id: roles.find((r) => r.key === "teacher")!.id,
    branch_id: null,
  });
  const temp = await token(teacherUser, `${OWN}-temp`);
  await call("POST", "/auth/change-password", { current_password: `${OWN}-temp`, new_password: OWN }, temp);

  // A custom scan-only gate role, all branches: no view/manage/branches.view.
  const gateRole = await call("POST", "/roles", {
    key: `id_gate_${RUN}`,
    name: "Gate only",
    permissions: ["idcards.scan"],
  });
  const gate = await call("POST", "/users", { username: gateUser, temporary_password: `${OWN}-temp` });
  await call("POST", `/users/${gate.id}/roles`, { role_id: gateRole.id, branch_id: null });
  const gateTemp = await token(gateUser, `${OWN}-temp`);
  await call("POST", "/auth/change-password", { current_password: `${OWN}-temp`, new_password: OWN }, gateTemp);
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
  await expect(page).toHaveURL(/\/(home|parent|teacher|admin(\/(attendance|fees|students|staff|academics|settings|announcements|my-announcements))?)$/, { timeout: 30_000 });
}
const noSideScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), page.url()).toBe(true);
const pdfPages = (pdf: Buffer) => (pdf.toString("latin1").match(/\/Type\s*\/Page[^s]/g) ?? []).length;

/** Close a print sheet (two taps: the sheet warns the codes cannot return). */
async function closeSheet(page: Page) {
  await page.getByRole("button", { name: "Done, close print sheet" }).click();
  await page.getByRole("button", { name: /Close without printing/ }).click();
  await expect(page.getByTestId("idcard-print-sheet")).toHaveCount(0);
}

test("flag off: APIs 403, no links, ID card routes 404", async ({ page }) => {
  setPilot(false);
  const principal = await token("principal", PW);
  const teacher = await token(teacherUser);
  expect((await raw("GET", "/idcards/cards", undefined, principal)).status()).toBe(403);
  expect((await raw("GET", "/idcards/scans", undefined, teacher)).status()).toBe(403);
  expect((await raw("GET", "/idcards/pickers", undefined, teacher)).status()).toBe(403);
  expect(
    (await raw("POST", "/idcards/scan", { branch_id: branchId, direction: "entry", manual_code: "AB2C3DEF45" }, teacher)).status(),
  ).toBe(403);
  expect((await raw("GET", "/idcards/cards", undefined, "")).status()).toBe(401);

  await signIn(page, "principal");
  await page.goto("/home");
  await expect(page.getByRole("link", { name: "ID cards", exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Gate scan", exact: true })).toHaveCount(0);
  await page.goto("/admin/idcards");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
  await page.goto("/admin/idcards/scan");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });

  await signIn(page, teacherUser, OWN);
  await page.goto("/teacher/idcards/scan");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
});

test("office: issue one card through the picker, print sheet, bulk section + staff", async ({ page }) => {
  setPilot(true);
  await signIn(page, "principal");
  await page.goto("/admin/idcards");
  await expect(page.getByRole("heading", { name: "ID cards", exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("No ID cards yet.")).toBeVisible();
  await noSideScroll(page);

  // Single issue: search by admission number, pick, issue.
  await page.getByLabel("Name or number", { exact: true }).fill(student.admission_no);
  const picker = page.getByLabel("Choose the person", { exact: true });
  await expect(picker.locator(`option[value="${student.id}"]`)).toHaveCount(1, { timeout: 30_000 });
  await picker.selectOption(student.id);
  await page.getByRole("button", { name: "Issue card", exact: true }).click();

  const sheet = page.getByTestId("idcard-print-sheet");
  await expect(sheet).toBeVisible({ timeout: 30_000 });
  await expect(sheet.getByText(/shown only this once/)).toBeVisible();
  const face = sheet.getByTestId("idcard-face");
  await expect(face).toHaveCount(1);
  await expect(face).toContainText(student.name);
  await expect(face).toContainText(student.admission_no);
  await expect(face.getByTestId("idcard-qr").locator("svg")).toBeVisible();
  studentCode = (await face.innerText()).match(CODE_RE)?.[0] ?? "";
  expect(studentCode, "manual code printed on the card").toBeTruthy();
  await noSideScroll(page);
  const pdf = await page.pdf({ format: "A4", printBackground: true, preferCSSPageSize: true });
  expect(pdfPages(pdf), "one card prints on one A4 page").toBe(1);
  await closeSheet(page);

  // Issuing again for the same student is refused in plain words.
  await page.getByLabel("Name or number", { exact: true }).fill(student.admission_no);
  await expect(picker.locator(`option[value="${student.id}"]`)).toHaveCount(1, { timeout: 30_000 });
  await picker.selectOption(student.id);
  await page.getByRole("button", { name: "Issue card", exact: true }).click();
  await expect(page.getByText(/already has an active card/)).toBeVisible({ timeout: 30_000 });

  // Bulk: the student's section (the student is skipped, classmates issued).
  const bulk = page.locator("form").filter({ has: page.getByRole("button", { name: "Make cards", exact: true }) });
  await bulk.getByLabel("Make cards for", { exact: true }).selectOption("section");
  await bulk.getByLabel("Section", { exact: true }).selectOption(student.section_id);
  await bulk.getByRole("button", { name: "Make cards", exact: true }).click();
  await expect(sheet).toBeVisible({ timeout: 30_000 });
  await expect(sheet.getByText(/skipped \(already had a card/)).toBeVisible();
  expect(await sheet.getByTestId("idcard-face").count()).toBeGreaterThanOrEqual(1);
  await closeSheet(page);

  // Bulk: all staff of the branch.
  await bulk.getByLabel("Make cards for", { exact: true }).selectOption("staff");
  await bulk.getByLabel("Branch", { exact: true }).selectOption(branchId);
  await bulk.getByRole("button", { name: "Make cards", exact: true }).click();
  await expect(sheet).toBeVisible({ timeout: 30_000 });
  const staffFace = sheet.getByTestId("idcard-face").first();
  await expect(staffFace).toContainText("STAFF");
  staffCode = (await staffFace.innerText()).match(CODE_RE)?.[0] ?? "";
  staffName = (await staffFace.locator("p").nth(1).innerText()).trim();
  expect(staffCode, "staff manual code printed").toBeTruthy();
  expect(staffName, "staff name printed").toBeTruthy();
  await closeSheet(page);

  // The list finds the student by search, with status and class.
  await page.goto(`/admin/idcards?q=${encodeURIComponent(student.admission_no)}`);
  const row = page.getByTestId("idcard-row").filter({ hasText: student.name });
  await expect(row).toHaveCount(1, { timeout: 30_000 });
  await expect(row).toContainText("Active");
  await noSideScroll(page);
});

test("gate: typed code marks present, duplicate, exit; regenerate kills the old code", async ({ page }) => {
  await signIn(page, "principal");
  await page.goto("/admin/idcards/scan");
  await expect(page.getByRole("heading", { name: "Gate scan", exact: true })).toBeVisible({ timeout: 30_000 });
  await page.getByLabel("Branch", { exact: true }).selectOption(branchId);
  await page.getByRole("button", { name: "Entry", exact: true }).click();
  await page.getByLabel("Gate code", { exact: true }).fill(studentCode);
  await page.getByRole("button", { name: "Mark with code", exact: true }).click();
  const result = page.getByTestId("scan-result");
  await expect(result).toContainText(/Present marked|Already present today/, { timeout: 30_000 });
  await expect(result).toContainText(student.name);
  await noSideScroll(page);

  // Same direction again straight away: duplicate, nothing changes.
  await page.getByLabel("Gate code", { exact: true }).fill(studentCode);
  await page.getByRole("button", { name: "Mark with code", exact: true }).click();
  await expect(result).toContainText("Already scanned just now", { timeout: 30_000 });

  // Exit is recorded.
  await page.getByRole("button", { name: "Exit", exact: true }).click();
  await page.getByLabel("Gate code", { exact: true }).fill(studentCode);
  await page.getByRole("button", { name: "Mark with code", exact: true }).click();
  await expect(result).toContainText("Exit recorded", { timeout: 30_000 });
  await expect(page.getByTestId("recent-scan").first()).toContainText(student.name);

  // An unknown code is refused in plain words.
  await page.getByLabel("Gate code", { exact: true }).fill("ZZZZ-ZZZZ-ZZ");
  await page.getByRole("button", { name: "Mark with code", exact: true }).click();
  await expect(page.getByText(/not a valid card/)).toBeVisible({ timeout: 30_000 });

  // Regenerate the student's card from the office list: new print sheet.
  await page.goto(`/admin/idcards?q=${encodeURIComponent(student.admission_no)}`);
  const row = page.getByTestId("idcard-row").filter({ hasText: student.name });
  await row.getByRole("button", { name: "Regenerate / reprint", exact: true }).click();
  await expect(row.getByText(/old printed card stops working/)).toBeVisible();
  await row.getByRole("button", { name: "Regenerate card", exact: true }).click();
  const sheet = page.getByTestId("idcard-print-sheet");
  await expect(sheet).toBeVisible({ timeout: 30_000 });
  const newCode = (await sheet.getByTestId("idcard-face").innerText()).match(CODE_RE)?.[0] ?? "";
  expect(newCode).toBeTruthy();
  expect(newCode).not.toBe(studentCode);
  await closeSheet(page);

  // The old code no longer works; the new one does.
  await page.goto("/admin/idcards/scan");
  await page.getByLabel("Branch", { exact: true }).selectOption(branchId);
  await page.getByLabel("Gate code", { exact: true }).fill(studentCode);
  await page.getByRole("button", { name: "Mark with code", exact: true }).click();
  await expect(page.getByText(/not a valid card/)).toBeVisible({ timeout: 30_000 });
  studentCode = newCode;
  await page.getByLabel("Gate code", { exact: true }).fill(studentCode);
  await page.getByRole("button", { name: "Mark with code", exact: true }).click();
  await expect(page.getByTestId("scan-result")).toContainText(/Already present today|Present marked|Already scanned just now/, {
    timeout: 30_000,
  });
});

test("gate offline: scan fails plainly, records nothing, typed code kept for retry", async ({ page }) => {
  const principal = await token("principal", PW);
  const scanTotal = async () =>
    ((await call("GET", "/idcards/scans?page_size=1", undefined, principal)) as { total: number }).total;
  await signIn(page, "principal");
  await page.goto("/admin/idcards/scan");
  await expect(page.getByRole("heading", { name: "Gate scan", exact: true })).toBeVisible({ timeout: 30_000 });
  await page.getByLabel("Branch", { exact: true }).selectOption(branchId);
  // A good scan first, so a stale success banner exists to be cleared.
  await page.getByLabel("Gate code", { exact: true }).fill(studentCode);
  await page.getByRole("button", { name: "Mark with code", exact: true }).click();
  await expect(page.getByTestId("scan-result")).toBeVisible({ timeout: 30_000 });
  const before = await scanTotal();

  await page.context().setOffline(true);
  await expect(page.getByTestId("scan-offline")).toContainText(/You are offline/);
  await page.getByLabel("Gate code", { exact: true }).fill(studentCode);
  await page.getByRole("button", { name: "Mark with code", exact: true }).click();
  await expect(page.getByText(/this scan was NOT recorded/)).toBeVisible();
  await expect(page.getByTestId("scan-result")).toHaveCount(0); // no stale success
  await expect(page.getByLabel("Gate code", { exact: true })).toHaveValue(studentCode); // kept for retry
  await page.context().setOffline(false);
  expect(await scanTotal(), "offline scan wrote no scan log row").toBe(before);

  // Back online the same typed code scans again (duplicate/already, never lost).
  await page.getByRole("button", { name: "Mark with code", exact: true }).click();
  await expect(page.getByTestId("scan-result")).toContainText(/Already|Present marked|Exit recorded/, {
    timeout: 30_000,
  });
  await noSideScroll(page);
});

test("revoke a staff card, teacher + gate-role screens, scan log, accountant has no access", async ({ page }) => {
  const principal = await token("principal", PW);
  await signIn(page, "principal");
  await page.goto(`/admin/idcards?q=${encodeURIComponent(staffName)}&person=staff`);
  const row = page.getByTestId("idcard-row").filter({ hasText: staffName }).first();
  await expect(row).toBeVisible({ timeout: 30_000 });
  await row.getByRole("button", { name: "Revoke", exact: true }).click();
  await expect(row.getByText(/stop working at the gate/)).toBeVisible();
  await row.getByRole("button", { name: "Revoke card", exact: true }).click();
  await expect(row.getByText(/Card revoked/)).toBeVisible({ timeout: 30_000 });
  await page.reload();
  await expect(page.getByTestId("idcard-row").filter({ hasText: staffName }).first()).toContainText("Revoked");

  // The revoked staff code is refused at the gate.
  await page.goto("/admin/idcards/scan");
  await page.getByLabel("Branch", { exact: true }).selectOption(branchId);
  await page.getByLabel("Gate code", { exact: true }).fill(staffCode);
  await page.getByRole("button", { name: "Mark with code", exact: true }).click();
  await expect(page.getByTestId("scan-result")).toContainText("This card is revoked", { timeout: 30_000 });

  // Scan log: the duplicate is findable by result filter.
  await page.goto("/admin/idcards?result=duplicate");
  await expect(page.getByTestId("scan-row").first()).toContainText("Duplicate scan", { timeout: 30_000 });
  await noSideScroll(page);

  // Teacher is scan-only now: no card list or scan log, but the scan
  // pickers give the gate branches.
  const teacher = await token(teacherUser);
  expect((await raw("GET", "/idcards/cards", undefined, teacher)).status()).toBe(403);
  expect((await raw("GET", "/idcards/scans", undefined, teacher)).status()).toBe(403);
  const teacherPickers = (await call("GET", "/idcards/pickers", undefined, teacher)) as {
    branches: { id: string }[];
  };
  expect(teacherPickers.branches.map((b) => b.id)).toContain(branchId);

  // Teacher gate screen: branch from pickers, manual scan works, the
  // session recent list shows it, camera falls back.
  await signIn(page, teacherUser, OWN);
  await page.goto("/teacher/idcards/scan");
  await expect(page.getByRole("heading", { name: "Gate scan", exact: true })).toBeVisible({ timeout: 30_000 });
  await page.getByLabel("Branch", { exact: true }).selectOption(branchId);
  await page.getByRole("button", { name: "Exit", exact: true }).click();
  await page.getByLabel("Gate code", { exact: true }).fill(studentCode);
  await page.getByRole("button", { name: "Mark with code", exact: true }).click();
  await expect(page.getByTestId("scan-result")).toContainText(/Exit recorded|Already scanned/, { timeout: 30_000 });
  await expect(page.getByTestId("recent-scan").first()).toContainText(student.name);
  await page.getByRole("button", { name: "Start camera", exact: true }).click();
  await expect(page.getByText(/camera could not be used|cannot scan QR codes/)).toBeVisible({ timeout: 30_000 });
  await noSideScroll(page);

  // Custom all-branches scan-only gate role: pickers list the branches,
  // card list/scan log stay 403, and the gate screen scans.
  const gate = await token(gateUser);
  expect((await raw("GET", "/idcards/cards", undefined, gate)).status()).toBe(403);
  expect((await raw("GET", "/idcards/scans", undefined, gate)).status()).toBe(403);
  const gatePickers = (await call("GET", "/idcards/pickers", undefined, gate)) as {
    branches: { id: string }[];
  };
  expect(gatePickers.branches.map((b) => b.id)).toContain(branchId);
  await signIn(page, gateUser, OWN);
  await page.goto("/admin/idcards/scan");
  await expect(page.getByRole("heading", { name: "Gate scan", exact: true })).toBeVisible({ timeout: 30_000 });
  await page.getByLabel("Branch", { exact: true }).selectOption(branchId);
  await page.getByLabel("Gate code", { exact: true }).fill(studentCode);
  await page.getByRole("button", { name: "Mark with code", exact: true }).click();
  await expect(page.getByTestId("scan-result")).toContainText(/Present marked|Already|Exit recorded/, {
    timeout: 30_000,
  });
  await noSideScroll(page);

  // The accountant holds no idcards permission: API 403, plain No access page.
  const accountant = await token("accountant", PW);
  expect((await raw("GET", "/idcards/cards", undefined, accountant)).status()).toBe(403);
  expect(
    (await raw("POST", "/idcards/cards", { person_type: "student", person_id: student.id }, accountant)).status(),
  ).toBe(403);
  await signIn(page, "accountant");
  await page.goto("/admin/idcards");
  await expect(page.getByText("No access", { exact: true })).toBeVisible({ timeout: 30_000 });
  expect(principal).toBeTruthy();
});

test("flag off again: APIs 403, no links, routes 404", async ({ page }) => {
  setPilot(false);
  const principal = await token("principal", PW);
  const teacher = await token(teacherUser);
  expect((await raw("GET", "/idcards/cards", undefined, principal)).status()).toBe(403);
  expect((await raw("GET", "/idcards/scans", undefined, teacher)).status()).toBe(403);

  await signIn(page, "principal");
  await page.goto("/home");
  await expect(page.getByRole("link", { name: "ID cards", exact: true })).toHaveCount(0);
  await page.goto("/admin/idcards");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });

  await signIn(page, teacherUser, OWN);
  await page.goto("/teacher/idcards/scan");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
});
