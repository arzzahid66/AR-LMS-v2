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

test("admin phone 360: clean top bar, language + sign out in profile dropdown", async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 0) >= 768, "phone top bar");
  await signIn(page, "School admin");
  // Nothing language/sign-out shaped sits in the bar itself.
  await expect(page.getByRole("group", { name: /language/i })).toBeHidden();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeHidden();
  await page.getByRole("button", { name: /signed in as/i }).click();
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  const group = menu.getByRole("group", { name: /language/i });
  await expect(group).toBeVisible();
  const box = await group.boundingBox();
  const width = page.viewportSize()?.width ?? 360;
  expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
  expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(width);
  await expect(group.getByRole("button")).toHaveCount(3);
  for (const name of [/english/i, /roman urdu/i]) {
    await expect(group.getByRole("button", { name })).toBeVisible();
  }
  await expect(menu.getByRole("button", { name: "Sign out" })).toBeVisible();
  await expect(menu).not.toContainText("Need help?");
  expect(await noHorizontalScroll(page)).toBe(true);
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
  await sidebar.getByRole("link", { name: "Students & staff: Students" }).click();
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

test("desktop 1440: no sidebar footer/help box, profile dropdown carries language + sign out @desktop", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, "School admin");
  await expect(page.getByTestId("shell-sidebar-footer")).toHaveCount(0);
  await expect(page.getByText("Need help?")).toHaveCount(0);
  await expect(page.getByRole("group", { name: /language/i })).toBeHidden();
  await page.getByRole("button", { name: /signed in as/i }).click();
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("group", { name: /language/i })).toBeVisible();
  const signOut = menu.getByRole("button", { name: "Sign out" });
  await expect(signOut).toBeVisible();
  expect((await signOut.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  expect(await noHorizontalScroll(page)).toBe(true);
});

test("phone drawer: no footer, help box or sign out inside", async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 0) >= 768, "phone drawer");
  await signIn(page, "School admin");
  await page.getByTestId("shell-bottom-nav").getByRole("button", { name: "More" }).click();
  const drawer = page.getByTestId("shell-drawer");
  await expect(drawer).toBeVisible();
  await expect(drawer.getByTestId("shell-sidebar-footer")).toHaveCount(0);
  await expect(drawer).not.toContainText("Need help?");
  await expect(drawer.getByRole("button", { name: "Sign out" })).toHaveCount(0);
});
