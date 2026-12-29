import { expect, test, type Page } from "@playwright/test";

// Responsive platform polish: phone bottom tab bar + drawer, tablet icon
// rail, desktop full sidebar — same menu, three device classes. Mock mode.
async function signIn(page: Page, role: string) {
  await page.goto("/login?school=al-noor");
  await page.getByRole("button", { name: role, exact: true }).click();
  await expect(page.locator("header")).toBeVisible();
}

const noHorizontalScroll = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

test("admin phone: bottom tabs Home/Students/Attendance/Fees/More, More opens drawer", async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 0) >= 768, "phone bottom bar");
  await signIn(page, "School admin");
  const bar = page.getByTestId("shell-bottom-nav");
  await expect(bar).toBeVisible();
  for (const name of ["Dashboard", "Students", "Attendance", "Fees"]) {
    await expect(bar.getByRole("link", { name, exact: true })).toBeVisible();
  }
  await expect(bar.getByRole("link", { name: "Dashboard" })).toHaveAttribute("aria-current", "page");
  // Thumb targets: every tab is at least 44px tall.
  for (const tab of await bar.locator("a, button").all()) {
    const box = await tab.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
  }
  await bar.getByRole("link", { name: "Fees", exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/fees$/);
  await expect(bar.getByRole("link", { name: "Fees", exact: true })).toHaveAttribute("aria-current", "page");
  expect(await noHorizontalScroll(page)).toBe(true);

  await bar.getByRole("button", { name: "More" }).click();
  await expect(page.getByTestId("shell-drawer")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("shell-drawer")).toBeHidden();
});

test("teacher phone: bottom bar carries their daily jobs", async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 0) >= 768, "phone bottom bar");
  await signIn(page, "Teacher");
  const bar = page.getByTestId("shell-bottom-nav");
  await expect(bar.getByRole("link", { name: "Home", exact: true })).toBeVisible();
  await expect(bar.getByRole("link", { name: "Attendance", exact: true })).toBeVisible();
  await expect(bar.getByRole("button", { name: "More" })).toBeVisible();
  expect(await noHorizontalScroll(page)).toBe(true);
});

test("tablet 768: icon rail sidebar, no bottom bar, content keeps the width @desktop", async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 1024 });
  await signIn(page, "School admin");
  const sidebar = page.getByTestId("shell-sidebar");
  await expect(sidebar).toBeVisible();
  const box = await sidebar.boundingBox();
  expect(box?.width ?? 999).toBeLessThanOrEqual(84);
  await expect(page.getByTestId("shell-bottom-nav")).toBeHidden();
  // Rail items stay one click away with full names for assistive tech.
  await sidebar.getByRole("link", { name: "People: Students" }).click();
  await expect(page).toHaveURL(/\/admin\/students$/);
  expect(await noHorizontalScroll(page)).toBe(true);
});

test("desktop 1440: full sidebar, no bottom bar @desktop", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, "School admin");
  const sidebar = page.getByTestId("shell-sidebar");
  await expect(sidebar).toBeVisible();
  const box = await sidebar.boundingBox();
  expect(box?.width ?? 0).toBeGreaterThanOrEqual(260);
  await expect(sidebar).toContainText("Al-Noor Public School");
  await expect(page.getByTestId("shell-bottom-nav")).toBeHidden();
  expect(await noHorizontalScroll(page)).toBe(true);
});
