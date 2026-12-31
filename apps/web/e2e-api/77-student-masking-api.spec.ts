import { expect, test, type Page } from "@playwright/test";

// Student sensitive fields: view-only staff see them masked, students.manage sees them whole.
test.skip(!!process.env.API_DOWN, "API is stopped");

async function login(page: Page, username: string) {
  await page.goto("/login?school=al-noor");
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill("fss-dev-pass-2026");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/(teacher|admin\/attendance|change-password)$/);
}

test("teacher sees masked sensitive fields, principal sees them whole", async ({ page }) => {
  test.setTimeout(180_000);
  // principal (students.manage): find a student, remember the detail URL
  await login(page, "principal");
  await page.goto("/admin/students", { waitUntil: "networkidle" });
  const href = await page.locator('main a[href*="/admin/students/"]').evaluateAll(
    (as) => as.map((a) => a.getAttribute("href") ?? "").find((x) => /students\/[0-9a-f-]{36}/.test(x)),
  );
  expect(href).toBeTruthy();
  await page.goto(href!, { waitUntil: "networkidle" });
  const principalText = await page.locator("main").innerText();
  expect(principalText).not.toContain("hidden because you can view");
  if (process.env.SHOTS) {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.screenshot({ path: process.env.SHOTS + "/01-principal-desktop.png", fullPage: true });
    await page.setViewportSize({ width: 360, height: 800 });
  }
  await page.context().clearCookies();

  // teacher (students.view only): same student, sensitive fields masked/hidden
  await login(page, "teacher");
  await page.goto(href!, { waitUntil: "networkidle" });
  const teacherText = await page.locator("main").innerText();
  expect(teacherText).toContain("hidden because you can view");
  // no unmasked Form-B / emergency phone pattern leaks
  expect(teacherText).not.toMatch(/\b\d{5}-\d{7}-\d\b/);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  if (process.env.SHOTS) {
    await page.screenshot({ path: process.env.SHOTS + "/02-teacher-360.png", fullPage: true });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.screenshot({ path: process.env.SHOTS + "/03-teacher-desktop.png", fullPage: true });
  }
});
