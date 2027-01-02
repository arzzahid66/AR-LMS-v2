import { spawnSync } from "node:child_process";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// M1 slice 1, API mode: real login, first-login password change, refresh, logout, forgot → OTP reset.
// Password changes and lockouts use throwaway users made per run, so the seed logins stay usable.
// The reset code is read from the dev mailer's log line in the API container (APP_ENV=local, no SMTP).

const SEED_PASSWORD = "fss-dev-pass-2026";
const WRONG = "Wrong username, email, phone or password. After several wrong tries, sign-in pauses for 15 minutes. Forgot it? Ask the school office.";
const API_CONTAINER = process.env.API_CONTAINER ?? "fss-lms-api-1";

const API = process.env.API_URL ?? "http://127.0.0.1:8000";
const RUN = Date.now().toString(36);
const TEMP_PASSWORD = "Temp-QA-pass-12345";

test.skip(!!process.env.API_DOWN, "API is stopped");

/** A new login in `school`. With `password` it has already done its first-login change. */
async function newUser(request: APIRequestContext, school: string, username: string, password?: string, email?: string) {
  const H = { "X-Tenant": school };
  const signIn = async (who: string, pw: string) =>
    (await (await request.post(`${API}/api/v1/auth/login`, { headers: H, data: { username: who, password: pw } })).json()).access_token;
  const admin = { ...H, Authorization: `Bearer ${await signIn("admin", SEED_PASSWORD)}` };
  const made = await request.post(`${API}/api/v1/users`, { headers: admin, data: { username, temporary_password: TEMP_PASSWORD, email } });
  expect(made.status()).toBe(201);
  if (password) {
    const own = { ...H, Authorization: `Bearer ${await signIn(username, TEMP_PASSWORD)}` };
    const changed = await request.post(`${API}/api/v1/auth/change-password`, { headers: own, data: { current_password: TEMP_PASSWORD, new_password: password } });
    expect(changed.status()).toBe(200);
  }
}

// The form's own message (Next's route announcer is also role="alert").
const formAlert = (page: Page) => page.locator('main [role="alert"]');

async function openLogin(page: Page, slug: string) {
  await page.goto(`/login?school=${slug}`);
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
}

async function submitLogin(page: Page, username: string, password: string) {
  await page.getByLabel("Username, email or phone").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  // Wait for the server action's answer, so the next check never reads the previous message.
  await Promise.all([
    page.waitForResponse((r) => r.request().method() === "POST"),
    page.getByRole("button", { name: "Sign in" }).click(),
  ]);
}

test("login form: browser checks, generic error, no tokens for browser JS", async ({ page, context }) => {
  await openLogin(page, "al-noor");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByText("Enter your username, email or phone")).toBeVisible();
  // One text field for all three: no email/tel type to block a username or phone.
  const identifier = page.getByLabel("Username, email or phone");
  await expect(identifier).toHaveAttribute("type", "text");
  await expect(identifier).toHaveAttribute("inputmode", "email");
  await expect(identifier).toHaveAttribute("autocomplete", "username");
  await expect(page.getByText("Enter your password")).toBeVisible();

  await submitLogin(page, "admin", "wrong-password-1");
  await expect(formAlert(page)).toHaveText(WRONG);
  await expect(page.getByLabel("Username, email or phone")).toHaveValue("admin"); // kept after the error
  await submitLogin(page, "nobody-here", "wrong-password-1");
  await expect(formAlert(page)).toHaveText(WRONG); // same message
  // Email and phone identifiers reach the API too (same generic answer here).
  await submitLogin(page, "nobody@example.com", "wrong-password-1");
  await expect(formAlert(page)).toHaveText(WRONG);
  await submitLogin(page, "03001234567", "wrong-password-1");
  await expect(formAlert(page)).toHaveText(WRONG);

  await submitLogin(page, "ADMIN", SEED_PASSWORD); // usernames are case-insensitive
  await expect(page).toHaveURL(/\/admin\/attendance$/); // office landing, not /home
  await expect(page.getByRole("button", { name: "admin", exact: true })).toBeVisible();

  const cookies = await context.cookies();
  for (const name of ["fss_at", "fss_rt"]) {
    const c = cookies.find((x) => x.name === name);
    expect(c, name).toBeDefined();
    expect(c?.httpOnly).toBe(true);
    expect(c?.sameSite).toBe("Lax");
  }
  expect(await page.evaluate(() => document.cookie)).not.toMatch(/fss_at|fss_rt/);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toMatch(/ey[A-Za-z0-9_-]{10,}\./);
  expect(await page.content()).not.toContain(cookies.find((x) => x.name === "fss_at")!.value);
});

test("expired access cookie: one refresh for parallel requests, session survives", async ({ page, context }) => {
  await openLogin(page, "al-noor");
  await submitLogin(page, "admin", SEED_PASSWORD);
  await expect(page).toHaveURL(/\/admin\/attendance$/);
  const before = (await context.cookies()).find((c) => c.name === "fss_rt")!.value;

  await context.clearCookies({ name: "fss_at" }); // as if the 15-minute token ran out
  // Three page loads at once with the same refresh token: without single-flight the API would see a
  // replayed token and revoke every session of this user.
  const responses = await Promise.all([0, 1, 2].map(() => page.request.get("/admin/attendance", { maxRedirects: 0 })));
  for (const r of responses) expect(r.status()).toBe(200);

  await page.reload();
  await expect(page.getByRole("button", { name: "admin", exact: true })).toBeVisible();
  const after = (await context.cookies()).find((c) => c.name === "fss_rt")!.value;
  expect(after).not.toBe(before); // rotated

  await page.goto("/home"); // redirects to the office landing
  await expect(page).toHaveURL(/\/admin\/attendance$/);
  await expect(page.getByRole("button", { name: "admin", exact: true })).toBeVisible();
});

test("first login: change password blocks the app, then logout and sign in again", async ({ page, request }) => {
  const user = `qa-first-${RUN}`;
  await newUser(request, "al-noor", user);
  await openLogin(page, "al-noor");
  await submitLogin(page, user, TEMP_PASSWORD);
  await expect(page).toHaveURL(/\/change-password$/);
  await expect(page.getByText("Choose your own password before you continue.")).toBeVisible();

  await page.goto("/home"); // blocked
  await expect(page).toHaveURL(/\/change-password$/);
  await page.goto("/");
  await expect(page).toHaveURL(/\/change-password$/);

  const form = page.locator("form").filter({ has: page.getByLabel("Current password") });
  await page.getByLabel("Current password").fill(TEMP_PASSWORD);
  await page.getByLabel("New password", { exact: true }).fill("short");
  await page.getByLabel("Repeat new password").fill("short");
  await form.getByRole("button", { name: "Save new password" }).click();
  await expect(page.getByText("Use at least 10 characters")).toBeVisible();

  await page.getByLabel("New password", { exact: true }).fill(`my-${user}-pass`);
  await page.getByLabel("Repeat new password").fill(`my-${user}-pass`);
  await form.getByRole("button", { name: "Save new password" }).click();
  await expect(page.getByText("The password must not contain your username")).toBeVisible();

  await page.getByLabel("Current password").fill("not-the-password-1");
  await page.getByLabel("New password", { exact: true }).fill("Garden-path-2027");
  await page.getByLabel("Repeat new password").fill("Garden-path-2027");
  await form.getByRole("button", { name: "Save new password" }).click();
  await expect(page.getByText("Your current password is not correct")).toBeVisible(); // from the API

  await page.getByLabel("Current password").fill(TEMP_PASSWORD);
  await page.getByLabel("New password", { exact: true }).fill("Garden-path-2027");
  await page.getByLabel("Repeat new password").fill("Garden-path-2027");
  await form.getByRole("button", { name: "Save new password" }).click();
  await expect(page).toHaveURL(/\/home$/); // no role/work area yet: /home is the fallback landing
  await expect(page.getByText(`Signed in as ${user}`)).toBeVisible();

  await page.getByRole("button", { name: user, exact: true }).click(); // profile dropdown
  await page.getByRole("menu").getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.goto("/home");
  await expect(page).toHaveURL(/\/login$/);

  await submitLogin(page, user, TEMP_PASSWORD);
  await expect(formAlert(page)).toHaveText(WRONG);
  await submitLogin(page, user, "Garden-path-2027");
  await expect(page).toHaveURL(/\/home$/); // no role/work area yet: /home is the fallback landing
});

function latestResetCode(since: string, username: string): string | null {
  const out = spawnSync("docker", ["logs", "--since", since, API_CONTAINER], { encoding: "utf8" });
  const pattern = new RegExp(`password reset code for ${username} \\(.*\\) is ([0-9]{6})`, "g");
  const all = [...`${out.stdout}${out.stderr}`.matchAll(pattern)];
  return all.length ? all[all.length - 1][1] : null;
}

test("forgot password: same message for any identifier; emailed code sets a new password once", async ({ page, request }) => {
  const user = `qa-forgot-${RUN}`;
  const email = `${user}@example.com`;
  await newUser(request, "city-grammar", user, SEED_PASSWORD, email);
  await page.goto("/forgot-password?school=city-grammar");
  await expect(page.getByRole("heading", { name: "Forgot your password?" })).toBeVisible();

  const sent = "If the account exists, a 6-digit code was sent to its email. It works for 10 minutes.";
  await page.getByLabel("Username or email").fill("no-such-user");
  await page.getByRole("button", { name: "Send code" }).click();
  await expect(page.getByRole("status")).toHaveText(sent); // same answer, account or not

  // Back to step 1 and ask by email this time (username-or-email identifier).
  await page.getByRole("button", { name: "Use a different username or email" }).click();
  const since = new Date(Date.now() - 2000).toISOString();
  await page.getByLabel("Username or email").fill(email);
  await page.getByRole("button", { name: "Send code" }).click();
  await expect(page.getByRole("status")).toHaveText(sent);
  await expect(page.getByRole("heading", { name: "Enter the code from your email" })).toBeVisible();

  let code: string | null = null;
  await expect.poll(() => (code = latestResetCode(since, user)), { timeout: 10_000 }).not.toBeNull();
  const wrong = (code![0] === "0" ? "1" : "0") + code!.slice(1);

  await page.getByLabel("6-digit code").fill(wrong);
  await page.getByLabel("New password", { exact: true }).fill("River-stone-2027");
  await page.getByLabel("Repeat new password").fill("River-stone-2027");
  await page.getByRole("button", { name: "Set new password" }).click();
  await expect(page.getByText("This code is wrong or has expired. Check it, or send a new code.")).toBeVisible();

  await page.getByLabel("6-digit code").fill(code!);
  await page.getByLabel("New password", { exact: true }).fill("River-stone-2027");
  await page.getByLabel("Repeat new password").fill("River-stone-2028");
  await page.getByRole("button", { name: "Set new password" }).click();
  await expect(page.getByText("The two passwords do not match")).toBeVisible(); // code not consumed
  await page.getByLabel("Repeat new password").fill("River-stone-2027");
  await page.getByRole("button", { name: "Set new password" }).click();
  await expect(page.getByRole("status")).toHaveText("Your password has been changed. You can sign in now.");

  // Single use: presenting the same code again is refused generically.
  const reuse = await request.post(`${API}/api/v1/auth/reset-password-otp`, {
    headers: { "X-Tenant": "city-grammar" },
    data: { username: user, code: code!, new_password: "Another-pass-2027" },
  });
  expect(reuse.status()).toBe(400);
  expect((await reuse.json()).detail).toBe("invalid or expired code");

  await page.goto("/login");
  await submitLogin(page, user, SEED_PASSWORD);
  await expect(formAlert(page)).toHaveText(WRONG);
  await submitLogin(page, user, "River-stone-2027");
  await expect(page).toHaveURL(/\/home$/); // no role/work area yet: /home is the fallback landing
  await expect(page.getByText(`Signed in as ${user}`)).toBeVisible();
});

test("a locked account looks like a wrong password", async ({ page, request }) => {
  const user = `qa-lock-${RUN}`;
  await newUser(request, "city-grammar", user, SEED_PASSWORD);
  await openLogin(page, "city-grammar");
  // Five wrong tries lock the account; the right password then gets the same answer.
  for (let i = 0; i < 6; i++) {
    await submitLogin(page, user, `wrong-password-${i}`);
    await expect(formAlert(page)).toHaveText(WRONG);
  }
  await submitLogin(page, user, SEED_PASSWORD);
  await expect(formAlert(page)).toHaveText(WRONG);
  await expect(page).toHaveURL(/\/login/);
});
