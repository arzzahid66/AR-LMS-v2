import { execSync } from "node:child_process";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// Phase 2: salaries & expenses (module payroll + flag salaries_expenses,
// pilot al-noor) at 360px: flag off = APIs 403, no links, routes 404; pilot
// on = principal adds a category + salary structure through the forms,
// generates payslips, records a partial payment, an overpay is refused in
// plain words, reverses the payment with a reason, pays in full by bank and
// prints one A4 payslip; the accountant enters an expense but gets no
// approve/reverse buttons (API 403 too), the principal approves one expense
// and rejects another with a reason, the accountant cancels a pending one;
// the linked teacher sees only their own payslip (another slip is 404) and
// prints it; flag off hides everything again.
// Turns the module/flag on/off on al-noor, relinks one staff record to a temp
// teacher login and creates QA structures/payslips/expenses (all restored or
// deleted afterwards): throwaway database only. QA_PSQL = a psql command, as
// in 51-exams-api.spec.ts.

const PW = "fss-dev-pass-2026";
const OWN = "Payroll-own-pass-77!";
const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const PSQL = process.env.QA_PSQL ?? "";
const S = "al-noor";
const RUN = Date.now().toString(36);
const teacherUser = `pr-t-${RUN}`;
const CATEGORY = `QA-PR Utilities ${RUN}`;
const NOTE = `QA-PR ${RUN}`;
const PERIOD = new Date(Date.now() + 5 * 3600 * 1000).toISOString().slice(0, 7);
const TODAY = new Date(Date.now() + 5 * 3600 * 1000).toISOString().slice(0, 10);

test.skip(!PSQL, "needs a throwaway database (QA_PSQL set)");
test.describe.configure({ mode: "serial", timeout: 180_000 });

let api: APIRequestContext;
let admin = "";
let modulePrior: boolean | null = null; // null = no tenant_modules row before
let flagPrior = { stage: "off", pilot: false };
let staffA = { id: "", name: "", branch_id: "" }; // the QA teacher's staff record
let staffB = { id: "", name: "", branch_id: "" };
let staffUserPrior = "";
let payslipA = "";
let categoryId = "";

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
      `UPDATE feature_flags SET stage = 'pilot' WHERE key = 'salaries_expenses' AND stage = 'off';` +
        `INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, 'salaries_expenses' ON CONFLICT DO NOTHING;` +
        `INSERT INTO tenant_modules (tenant_id, module_key, enabled) SELECT current_setting('app.tenant_id')::uuid, 'payroll', true ON CONFLICT (tenant_id, module_key) DO UPDATE SET enabled = true;`,
    );
  } else {
    sql(
      `DELETE FROM feature_flag_tenants WHERE flag_key = 'salaries_expenses' AND tenant_id = current_setting('app.tenant_id')::uuid;`,
    );
    if (flagPrior.pilot)
      sql(
        `INSERT INTO feature_flag_tenants (tenant_id, flag_key) SELECT current_setting('app.tenant_id')::uuid, 'salaries_expenses' ON CONFLICT DO NOTHING;`,
      );
    sql(
      `UPDATE feature_flags SET stage = '${flagPrior.stage}' WHERE key = 'salaries_expenses'` +
        (flagPrior.stage === "off"
          ? ` AND NOT EXISTS (SELECT 1 FROM feature_flag_tenants WHERE flag_key = 'salaries_expenses')`
          : "") +
        `;`,
    );
    if (modulePrior === null)
      sql(
        `DELETE FROM tenant_modules WHERE module_key = 'payroll' AND tenant_id = current_setting('app.tenant_id')::uuid;`,
      );
    else
      sql(
        `UPDATE tenant_modules SET enabled = ${modulePrior} WHERE module_key = 'payroll' AND tenant_id = current_setting('app.tenant_id')::uuid;`,
      );
  }
}

const cleanup = () => {
  if (staffA.id)
    sql(`UPDATE staff SET user_id = ${staffUserPrior ? `'${staffUserPrior}'` : "NULL"} WHERE id = '${staffA.id}';`);
  sql(
    // Children first (FKs do not cascade); only this spec's QA rows go.
    `DELETE FROM salary_payments WHERE payslip_id IN (SELECT p.id FROM payslips p JOIN salary_structures s ON s.id = p.structure_id WHERE s.note LIKE 'QA-PR %');` +
      `DELETE FROM payslips WHERE structure_id IN (SELECT id FROM salary_structures WHERE note LIKE 'QA-PR %');` +
      `DELETE FROM salary_structures WHERE note LIKE 'QA-PR %';` +
      `DELETE FROM expenses WHERE note LIKE 'QA-PR %';` +
      `DELETE FROM expense_categories WHERE name LIKE 'QA-PR %';` +
      `DELETE FROM refresh_tokens WHERE user_id IN (SELECT id FROM users WHERE username = '${teacherUser}');` +
      `DELETE FROM user_roles WHERE user_id IN (SELECT id FROM users WHERE username = '${teacherUser}');` +
      `DELETE FROM users WHERE username = '${teacherUser}';`,
  );
};

test.beforeAll(async ({ playwright }) => {
  api = await playwright.request.newContext();
  admin = await token("admin", PW);
  const prior = lastLine(sql(`SELECT enabled FROM tenant_modules WHERE module_key = 'payroll';`));
  modulePrior = prior === "" ? null : prior === "t" || prior === "true";
  flagPrior = {
    stage: lastLine(sql(`SELECT stage FROM feature_flags WHERE key = 'salaries_expenses';`)),
    pilot:
      lastLine(
        sql(
          `SELECT count(*) FROM feature_flag_tenants WHERE flag_key = 'salaries_expenses' AND tenant_id = current_setting('app.tenant_id')::uuid;`,
        ),
      ) !== "0",
  };
  setPilot(false); // start from off, whatever a previous run left
  cleanup();

  const staff = (await call("GET", "/students/staff?status=active&page_size=200")) as {
    items: { id: string; name: string; branch_id: string; user_id: string | null }[];
  };
  expect(staff.items.length, "seeded school has at least two active staff").toBeGreaterThanOrEqual(2);
  staffA = staff.items[0]!;
  staffB = staff.items[1]!;
  // From the API, not SQL: an empty SQL value would read back as the tenant id line.
  staffUserPrior = staff.items[0]!.user_id ?? "";

  const roles = (await call("GET", "/roles")) as { id: string; key: string }[];
  const user = await call("POST", "/users", { username: teacherUser, temporary_password: `${OWN}-temp` });
  await call("POST", `/users/${user.id}/roles`, {
    role_id: roles.find((r) => r.key === "teacher")!.id,
    branch_id: null,
  });
  await call("POST", "/auth/change-password", { current_password: `${OWN}-temp`, new_password: OWN }, await token(teacherUser, `${OWN}-temp`));
  await call("PATCH", `/students/staff/${staffA.id}`, { user_id: user.id });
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
  await expect(page).toHaveURL(/\/(teacher|admin\/(attendance|fees))$/, { timeout: 30_000 });
}
const noSideScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), page.url()).toBe(true);
const pdfPages = (pdf: Buffer) => (pdf.toString("latin1").match(/\/Type\s*\/Page[^s]/g) ?? []).length;

test("flag off: APIs 403, no links, payroll routes 404", async ({ page }) => {
  setPilot(false);
  const principal = await token("principal", PW);
  const accountant = await token("accountant", PW);
  const teacher = await token(teacherUser);
  expect((await raw("GET", "/payroll/summary?period=" + PERIOD, undefined, principal)).status()).toBe(403);
  expect((await raw("GET", "/payroll/payslips", undefined, accountant)).status()).toBe(403);
  expect((await raw("GET", "/payroll/my-payslips", undefined, teacher)).status()).toBe(403);
  expect((await raw("GET", "/payroll", undefined, "")).status()).toBe(401);

  await signIn(page, "principal");
  await page.goto("/home");
  await expect(page.getByRole("link", { name: "Salaries & expenses" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "My payslips" })).toHaveCount(0);
  await page.goto("/admin/payroll");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });

  await signIn(page, teacherUser, OWN);
  await page.goto("/teacher/payslips");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
});

test("office: category, salary structure and generate through the forms", async ({ page }) => {
  setPilot(true);
  const principal = await token("principal", PW);
  await signIn(page, "principal");
  await page.goto(`/admin/payroll?period=${PERIOD}&category=1`);
  await expect(page.getByRole("heading", { name: "Salaries & expenses", exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("payroll-net")).toBeVisible();
  await page.getByLabel("Category name", { exact: true }).fill(CATEGORY);
  await page.getByRole("button", { name: "Save category" }).click();
  await expect(page.getByText("Category saved.", { exact: true })).toBeVisible({ timeout: 30_000 });
  await noSideScroll(page);

  const categories = (await call("GET", "/payroll/expense-categories", undefined, principal)) as {
    id: string; name: string; branch_id: string | null;
  }[];
  const category = categories.find((c) => c.name === CATEGORY);
  expect(category, "category saved").toBeTruthy();
  expect(category!.branch_id).toBeNull();
  categoryId = category!.id;

  await page.goto(`/admin/payroll?period=${PERIOD}&structure=new`);
  const form = page.locator("form").filter({ has: page.getByLabel("Basic salary (Rs)", { exact: true }) }).last();
  await form.getByLabel("Staff member", { exact: true }).selectOption(staffA.id);
  await form.getByLabel("From month", { exact: true }).fill(PERIOD);
  await form.getByLabel("Basic salary (Rs)", { exact: true }).fill("45000");
  await form.getByLabel("Allowances (Rs)", { exact: true }).fill("5000");
  await form.getByLabel("Deductions (Rs)", { exact: true }).fill("1000");
  await form.getByLabel("Note (optional)", { exact: true }).fill(NOTE);
  await expect(form.getByText("Rs 49,000")).toBeVisible();
  await form.getByRole("button", { name: "Save structure" }).click();
  await expect(form.getByText("Salary structure saved.", { exact: true })).toBeVisible({ timeout: 30_000 });
  await noSideScroll(page);

  await page.goto(`/admin/payroll?period=${PERIOD}`);
  await page.getByRole("button", { name: "Generate payslips" }).click();
  await expect(page.getByText(/Done: 1 new/)).toBeVisible({ timeout: 30_000 });
  await page.reload();
  const card = page.getByTestId("payslip-card").filter({ hasText: staffA.name });
  await expect(card).toContainText("Rs 49,000");
  await expect(card).toContainText("Unpaid");
  await noSideScroll(page);

  const slips = (await call("GET", `/payroll/payslips?period=${PERIOD}`, undefined, principal)) as {
    id: string; staff_id: string; net_minor: number; status: string;
  }[];
  const slip = slips.find((s) => s.staff_id === staffA.id);
  expect(slip, "payslip generated").toBeTruthy();
  expect(slip!.net_minor).toBe(4_900_000);
  payslipA = slip!.id;

  // Generating again is a no-op (idempotent).
  const again = await call("POST", "/payroll/payslips/generate", { period: PERIOD }, principal);
  expect(again.created).toBe(0);
  expect(again.unchanged).toBeGreaterThanOrEqual(1);
});

test("payslip: partial payment, overpay refused, reverse, pay in full, print A4", async ({ page }) => {
  const principal = await token("principal", PW);
  await signIn(page, "principal");
  await page.goto(`/admin/payroll/payslips/${payslipA}`);
  await expect(page.getByRole("heading", { name: /Payslip/ })).toBeVisible({ timeout: 30_000 });

  const pay = page.locator("form").filter({ has: page.getByLabel("Amount paid (Rs)", { exact: true }) }).last();
  await pay.getByLabel("Amount paid (Rs)", { exact: true }).fill("20000");
  await pay.getByLabel("Paid on", { exact: true }).fill(TODAY);
  await pay.getByRole("button", { name: "Save payment" }).click();
  await expect(pay.getByText("Payment recorded.", { exact: true })).toBeVisible({ timeout: 30_000 });
  await page.reload();
  await expect(page.getByTestId("payment-row")).toHaveCount(1);
  await expect(page.getByText("Rs 29,000").first()).toBeVisible();
  await noSideScroll(page);

  // Overpaying the balance is refused in plain words, nothing saved.
  const pay2 = page.locator("form").filter({ has: page.getByLabel("Amount paid (Rs)", { exact: true }) }).last();
  await pay2.getByLabel("Amount paid (Rs)", { exact: true }).fill("99999");
  await pay2.getByRole("button", { name: "Save payment" }).click();
  await expect(pay2.getByText(/more than the balance left/)).toBeVisible({ timeout: 30_000 });
  const detail = await call("GET", `/payroll/payslips/${payslipA}`, undefined, principal);
  expect(detail.payments).toHaveLength(1);
  expect(detail.paid_minor).toBe(2_000_000);
  expect(detail.status).toBe("partial");

  // Reverse the partial payment with a reason; the ledger keeps both rows.
  await page.getByRole("link", { name: "Reverse", exact: true }).click();
  await page.getByLabel("Why is it reversed?", { exact: true }).fill(`${NOTE} wrong amount`);
  await page.getByRole("button", { name: "Reverse payment" }).click();
  await expect(page.getByText("Done.", { exact: true })).toBeVisible({ timeout: 30_000 });
  await page.reload();
  await expect(page.getByTestId("payment-row")).toHaveCount(2);
  await expect(page.getByText("Reversal", { exact: true })).toBeVisible();

  // Pay the full net by bank (reference required by the form and the API).
  const pay3 = page.locator("form").filter({ has: page.getByLabel("Amount paid (Rs)", { exact: true }) }).last();
  await pay3.getByLabel("Amount paid (Rs)", { exact: true }).fill("49000");
  await pay3.getByLabel("Paid by", { exact: true }).selectOption("bank");
  await pay3.getByLabel("Paid on", { exact: true }).fill(TODAY);
  await pay3.getByRole("button", { name: "Save payment" }).click();
  await expect(pay3.getByText(/bank payment needs a reference/)).toBeVisible({ timeout: 30_000 });
  await pay3.getByLabel("Reference", { exact: true }).fill(`${NOTE}-TXN`);
  await pay3.getByRole("button", { name: "Save payment" }).click();
  await expect(pay3.getByText("Payment recorded.", { exact: true })).toBeVisible({ timeout: 30_000 });
  await page.reload();
  await expect(page.getByTestId("payment-row")).toHaveCount(3);
  const paid = await call("GET", `/payroll/payslips/${payslipA}`, undefined, principal);
  expect(paid.status).toBe("paid");
  expect(paid.balance_minor).toBe(0);

  await page.goto(`/admin/payroll/payslips/${payslipA}/print`);
  await expect(page.getByTestId("payslip-sheet")).toContainText(staffA.name, { timeout: 30_000 });
  await expect(page.getByTestId("payslip-sheet")).toContainText("Rs 49,000");
  await noSideScroll(page);
  const pdf = await page.pdf({ format: "A4", printBackground: true, preferCSSPageSize: true });
  expect(pdfPages(pdf), "payslip prints on one A4 page").toBe(1);
});

test("expenses: accountant enters, principal approves/rejects, accountant cancels pending", async ({ page }) => {
  const principal = await token("principal", PW);
  const accountant = await token("accountant", PW);

  // The accountant enters an expense through the form (no approve buttons).
  await signIn(page, "accountant");
  await page.goto(`/admin/payroll?period=${PERIOD}&expense=1`);
  await expect(page.getByRole("heading", { name: "Salaries & expenses", exact: true })).toBeVisible({ timeout: 30_000 });
  const form = page.locator("form").filter({ has: page.getByLabel("Amount (Rs)", { exact: true }) }).last();
  await form.getByLabel("Category", { exact: true }).selectOption(categoryId);
  await form.getByLabel("Amount (Rs)", { exact: true }).fill("1250.50");
  await form.getByLabel("Expense date", { exact: true }).fill(TODAY);
  await form.getByLabel("Note (optional)", { exact: true }).fill(NOTE);
  await form.getByRole("button", { name: "Save expense" }).click();
  await expect(form.getByText(/waits for approval/)).toBeVisible({ timeout: 30_000 });
  await page.goto(`/admin/payroll?period=${PERIOD}`);
  const row = page.getByTestId("expense-row").filter({ hasText: CATEGORY }).first();
  await expect(row).toContainText("Waiting for approval");
  await expect(row.getByRole("link", { name: "Approve", exact: true })).toHaveCount(0);
  await expect(row.getByRole("link", { name: "Reject", exact: true })).toHaveCount(0);
  await noSideScroll(page);

  const expenses = (await call("GET", `/payroll/expenses?period=${PERIOD}`, undefined, principal)) as {
    id: string; status: string; amount_minor: number; note: string | null;
  }[];
  const entered = expenses.find((e) => e.note === NOTE);
  expect(entered, "expense saved").toBeTruthy();
  expect(entered!.amount_minor).toBe(125_050);
  expect(entered!.status).toBe("pending");

  // The accountant cannot approve or reverse at the API either.
  expect((await raw("POST", `/payroll/expenses/${entered!.id}/approve`, {}, accountant)).status()).toBe(403);
  const detail = await call("GET", `/payroll/payslips/${payslipA}`, undefined, principal);
  const bankPayment = detail.payments.find((p: { amount_minor: number }) => p.amount_minor === 4_900_000);
  expect(
    (await raw("POST", `/payroll/payments/${bankPayment.id}/reverse`, { reason: NOTE }, accountant)).status(),
  ).toBe(403);

  // The principal approves it through the UI; it now counts in the summary.
  await signIn(page, "principal");
  await page.goto(`/admin/payroll?period=${PERIOD}`);
  await page
    .getByTestId("expense-row")
    .filter({ hasText: CATEGORY })
    .first()
    .getByRole("link", { name: "Approve", exact: true })
    .click();
  const approveForm = page.locator("form").filter({ has: page.getByText("Approve this expense?") }).last();
  await approveForm.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(approveForm.getByText("Done.", { exact: true })).toBeVisible({ timeout: 30_000 });
  const summary = await call("GET", `/payroll/summary?period=${PERIOD}`, undefined, principal);
  expect(summary.expenses_approved_minor).toBeGreaterThanOrEqual(125_050);
  expect(summary.salaries_due_minor).toBeGreaterThanOrEqual(4_900_000);
  expect(summary.salaries_paid_minor).toBeGreaterThanOrEqual(4_900_000);

  // A second expense is rejected with a reason the enterer can read.
  const second = await call(
    "POST",
    "/payroll/expenses",
    { branch_id: staffA.branch_id, category_id: categoryId, amount_minor: 50_000, expense_date: TODAY, note: NOTE },
    accountant,
  );
  await page.goto(`/admin/payroll?period=${PERIOD}&decide=${second.id}&decision=reject`);
  const rejectForm = page.locator("form").filter({ has: page.getByText("Reject this expense?") }).last();
  await rejectForm.getByLabel(/Why is it rejected/).fill(`${NOTE} no bill attached`);
  await rejectForm.getByRole("button", { name: "Reject", exact: true }).click();
  await expect(rejectForm.getByText("Done.", { exact: true })).toBeVisible({ timeout: 30_000 });
  await page.goto(`/admin/payroll?period=${PERIOD}`);
  await expect(page.getByText("no bill attached")).toBeVisible({ timeout: 30_000 });

  // A third, still pending, is cancelled by the accountant who entered it.
  const third = await call(
    "POST",
    "/payroll/expenses",
    { branch_id: staffA.branch_id, category_id: categoryId, amount_minor: 30_000, expense_date: TODAY, note: NOTE },
    accountant,
  );
  await signIn(page, "accountant");
  await page.goto(`/admin/payroll?period=${PERIOD}&decide=${third.id}&decision=cancel`);
  const cancelForm = page.locator("form").filter({ has: page.getByText("Cancel this expense?") }).last();
  await cancelForm.getByLabel("Why is it cancelled?", { exact: true }).fill(`${NOTE} entered twice`);
  await cancelForm.getByRole("button", { name: "Cancel expense", exact: true }).click();
  await expect(cancelForm.getByText("Done.", { exact: true })).toBeVisible({ timeout: 30_000 });
  const after = (await call("GET", `/payroll/expenses?period=${PERIOD}`, undefined, principal)) as {
    id: string; status: string;
  }[];
  expect(after.find((e) => e.id === entered!.id)?.status).toBe("approved");
  expect(after.find((e) => e.id === second.id)?.status).toBe("rejected");
  expect(after.find((e) => e.id === third.id)?.status).toBe("cancelled");
});

test("teacher sees only their own payslip and prints it", async ({ page }) => {
  const principal = await token("principal", PW);
  const teacher = await token(teacherUser);
  // A second staff member's slip exists; the teacher must never reach it.
  await call(
    "POST",
    "/payroll/structures",
    { staff_id: staffB.id, effective_month: PERIOD, basic_minor: 3_000_000, allowances_minor: 0, deductions_minor: 0, note: NOTE },
    principal,
  );
  await call("POST", "/payroll/payslips/generate", { period: PERIOD }, principal);
  const slips = (await call("GET", `/payroll/payslips?period=${PERIOD}`, undefined, principal)) as {
    id: string; staff_id: string;
  }[];
  const other = slips.find((s) => s.staff_id === staffB.id);
  expect(other, "second payslip generated").toBeTruthy();

  const mine = (await call("GET", "/payroll/my-payslips", undefined, teacher)) as { id: string; staff_id: string }[];
  expect(mine.length).toBeGreaterThanOrEqual(1);
  expect(mine.every((s) => s.staff_id === staffA.id)).toBe(true);
  expect((await raw("GET", `/payroll/my-payslips/${other!.id}`, undefined, teacher)).status()).toBe(404);
  expect((await raw("GET", "/payroll/payslips", undefined, teacher)).status()).toBe(403);

  await signIn(page, teacherUser, OWN);
  await page.goto("/teacher/payslips");
  await expect(page.getByRole("heading", { name: "My payslips", exact: true })).toBeVisible({ timeout: 30_000 });
  const card = page.getByTestId("payslip-card").first();
  await expect(card).toContainText("Rs 49,000");
  await expect(card).toContainText("Paid");
  await noSideScroll(page);
  await card.click();
  await expect(page.getByRole("heading", { name: /Payslip/ })).toBeVisible({ timeout: 30_000 });
  await page.getByRole("link", { name: "Print / save PDF" }).click();
  await expect(page.getByTestId("payslip-sheet")).toContainText(staffA.name, { timeout: 30_000 });
  await noSideScroll(page);
  const pdf = await page.pdf({ format: "A4", printBackground: true, preferCSSPageSize: true });
  expect(pdfPages(pdf), "own payslip prints on one A4 page").toBe(1);
});

test("flag off again: APIs 403, no links, routes 404", async ({ page }) => {
  setPilot(false);
  const principal = await token("principal", PW);
  const teacher = await token(teacherUser);
  expect((await raw("GET", "/payroll/payslips", undefined, principal)).status()).toBe(403);
  expect((await raw("GET", "/payroll/my-payslips", undefined, teacher)).status()).toBe(403);

  await signIn(page, "principal");
  await page.goto("/home");
  await expect(page.getByRole("link", { name: "Salaries & expenses" })).toHaveCount(0);
  await page.goto("/admin/payroll");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });

  await signIn(page, teacherUser, OWN);
  await page.goto("/teacher/payslips");
  await expect(page.getByText("Page not found")).toBeVisible({ timeout: 30_000 });
});
