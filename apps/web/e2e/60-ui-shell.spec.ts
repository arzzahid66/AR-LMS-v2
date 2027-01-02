import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";

// Spec 60: professional UI shell — grouped left sidebar (click-to-expand,
// active group auto-opens), collapse toggle, mobile drawer, menu search,
// breadcrumbs; parent portal keeps its own shell. Mock mode (no passwords
// here, so the password eye is covered by unit tests + the API-mode shot).
// Screenshots land outside the repo for owner review.
const SHOTS = process.env.UI_SHELL_SHOTS ?? `${process.env.HOME}/workspace/AR-LMS-v2-screenshots/ui-shell`;
mkdirSync(SHOTS, { recursive: true });

async function signIn(page: Page, role: string) {
  await page.goto("/login?school=al-noor");
  await page.getByRole("button", { name: role, exact: true }).click();
  await expect(page.locator("header")).toBeVisible();
}

const nav = (page: Page) => page.getByRole("navigation", { name: "Main menu" }).filter({ visible: true });
const noHorizontalScroll = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

test("admin desktop: grouped sidebar, expand, search, breadcrumbs, collapse @desktop", async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 0) < 768, "desktop sidebar");
  await signIn(page, "School admin");
  await expect(page).toHaveURL(/\/admin$/);
  const sidebar = page.getByTestId("shell-sidebar");
  await expect(sidebar).toBeVisible();
  await expect(sidebar).toContainText("Al-Noor Public School");
  // Home auto-expands (active route); other groups start closed.
  await expect(nav(page).getByRole("link", { name: "Dashboard" })).toBeVisible();
  await expect(nav(page).getByRole("button", { name: /Students & staff/ })).toHaveAttribute("aria-expanded", "false");
  await nav(page).getByRole("button", { name: /Students & staff/ }).click();
  await expect(nav(page).getByRole("link", { name: "Students" })).toBeVisible();
  await nav(page).getByRole("button", { name: /Fees & money/ }).click();
  await expect(nav(page).getByRole("link", { name: "Fees", exact: true })).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/01-admin-desktop-expanded.png` });

  // Menu search finds an allowed feature and navigates; breadcrumb follows.
  await page.getByLabel("Search menu and features").fill("fees");
  await page.getByRole("option", { name: /Fees/ }).first().click();
  await expect(page).toHaveURL(/\/admin\/fees$/);
  // Section page: no breadcrumb repeating the title (sidebar + heading say it).
  await expect(page.getByRole("navigation", { name: "Breadcrumb" })).toHaveCount(0);
  // Fees group auto-expanded for the route.
  await expect(nav(page).getByRole("button", { name: /Fees & money/ })).toHaveAttribute("aria-expanded", "true");

  // Collapse to an icon rail, then expand again.
  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  await expect(nav(page).getByRole("link", { name: "Home: Dashboard" })).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/02-admin-desktop-collapsed.png` });
  await page.getByRole("button", { name: "Expand sidebar" }).click();
  await expect(nav(page).getByRole("button", { name: /Students & staff/ })).toBeVisible();
  expect(await noHorizontalScroll(page)).toBe(true);
});

test("admin phone: drawer with overlay, group expand, no overflow", async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 0) >= 768, "phone drawer");
  await signIn(page, "School admin");
  await expect(page.getByTestId("shell-sidebar")).toBeHidden();
  // One door to the drawer on a phone: the bottom bar's More (no top hamburger).
  await expect(page.getByRole("button", { name: "Open menu" })).toHaveCount(0);
  await page.getByTestId("shell-bottom-nav").getByRole("button", { name: "More" }).click();
  const drawer = page.getByTestId("shell-drawer");
  await expect(drawer).toBeVisible();
  await expect(drawer).toContainText("Al-Noor Public School");
  await nav(page).getByRole("button", { name: /Fees & money/ }).click();
  await expect(nav(page).getByRole("link", { name: "Fees", exact: true })).toBeVisible();
  expect(await noHorizontalScroll(page)).toBe(true);
  await page.screenshot({ path: `${SHOTS}/03-admin-mobile-drawer-360.png` });
  await nav(page).getByRole("link", { name: "Fees", exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/fees$/);
  await expect(drawer).toBeHidden();
  expect(await noHorizontalScroll(page)).toBe(true);
  await page.screenshot({ path: `${SHOTS}/04-admin-mobile-fees-360.png` });
});

test("teacher desktop: grouped sidebar with own sections @desktop", async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 0) < 768, "desktop sidebar");
  await signIn(page, "Teacher");
  await expect(page.getByTestId("shell-sidebar")).toBeVisible();
  // Plain daily-first heading, open by default: no tap to reach Attendance.
  await expect(nav(page).getByRole("button", { name: /Every day/ })).toHaveAttribute("aria-expanded", "true");
  await expect(nav(page).getByRole("link", { name: "Attendance", exact: true })).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/05-teacher-desktop.png` });
});

// QA probe (teacher-more-easy): phone bottom bar + More drawer headings.
// Mock al-noor teacher has only Home + Attendance allowed, so Study/Other
// headings must not render empty.
test("teacher phone: bottom bar daily picks, More drawer plain heading, no overflow", async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 0) >= 768, "phone bottom bar");
  await signIn(page, "Teacher");
  const bottom = page.getByTestId("shell-bottom-nav");
  await expect(bottom).toBeVisible();
  const hrefs = await bottom.locator("a").evaluateAll((links) => links.map((a) => a.getAttribute("href")));
  expect(hrefs).toEqual(["/teacher", "/teacher/attendance"]);
  await bottom.getByRole("button", { name: "More" }).click();
  const drawer = page.getByTestId("shell-drawer");
  await expect(drawer).toBeVisible();
  await expect(nav(page).getByRole("button", { name: /Every day/ })).toHaveAttribute("aria-expanded", "true");
  await expect(nav(page).getByRole("button", { name: /Study & results/ })).toHaveCount(0);
  await expect(nav(page).getByRole("button", { name: /Other things/ })).toHaveCount(0);
  expect(await noHorizontalScroll(page)).toBe(true);
  await nav(page).getByRole("link", { name: "Attendance", exact: true }).click();
  await expect(page).toHaveURL(/\/teacher\/attendance$/);
  await expect(drawer).toBeHidden();
  expect(await noHorizontalScroll(page)).toBe(true);
});

test("platform desktop: grouped console with Settings → Domains @desktop", async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 0) < 768, "desktop sidebar");
  await signIn(page, "Super admin");
  await expect(page).toHaveURL(/\/platform$/);
  await expect(page.locator("header")).toContainText("Platform console");
  await nav(page).getByRole("button", { name: /Schools/ }).click();
  await expect(nav(page).getByRole("link", { name: "Add a school" })).toBeVisible();
  await nav(page).getByRole("button", { name: /Settings/ }).click();
  await expect(nav(page).getByRole("link", { name: "Domains", exact: true })).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/06-platform-desktop.png` });
});

test("parent keeps its own shell (no sidebar, no drawer)", async ({ page }) => {
  await signIn(page, "Parent");
  await expect(page.getByTestId("shell-sidebar")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Open menu" })).toHaveCount(0);
  await expect(page.locator("header")).toContainText("Al-Noor Public School");
  expect(await noHorizontalScroll(page)).toBe(true);
});
