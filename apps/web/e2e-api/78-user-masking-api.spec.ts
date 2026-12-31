import { expect, test } from "@playwright/test";

// users.view without users.manage sees masked email/phone; admin sees them whole.
test.skip(!!process.env.API_DOWN, "API is stopped");

test("admin user detail shows contact details whole, no masked note", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/login?school=al-noor");
  await page.getByLabel("Username").fill("admin");
  await page.getByLabel("Password", { exact: true }).fill("fss-dev-pass-2026");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/admin\/attendance$/);
  await page.goto("/admin/settings/users", { waitUntil: "networkidle" });
  const href = await page.locator('main a[href*="/admin/settings/users/"]').evaluateAll(
    (as) => as.map((a) => a.getAttribute("href") ?? "").find((x) => /users\/[0-9a-f-]{36}/.test(x)),
  );
  expect(href).toBeTruthy();
  await page.goto(href!, { waitUntil: "networkidle" });
  const text = await page.locator("main").innerText();
  expect(text).not.toContain("hidden because you can view users");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  if (process.env.SHOTS) {
    await page.screenshot({ path: process.env.SHOTS + "/01-admin-user-360.png", fullPage: true });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.screenshot({ path: process.env.SHOTS + "/02-admin-user-desktop.png", fullPage: true });
  }
});
