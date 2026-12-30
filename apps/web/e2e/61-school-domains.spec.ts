import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";

// Spec 61: Super Admin domain settings + school Domains card (mock mode —
// the same components API mode uses, with the state machine simulated
// locally). Settings → Domains replaces the coming-soon placeholder; a base
// domain change asks for confirmation and reports the backfill; a school's
// platform subdomain is automatic and a custom domain goes pending →
// verified → active with one-time DNS records. Screenshots outside the repo.
const SHOTS = process.env.DOMAINS_SHOTS ?? `${process.env.HOME}/workspace/AR-LMS-v2-screenshots/phase2-school-domains`;
mkdirSync(SHOTS, { recursive: true });

async function signInSuperAdmin(page: Page) {
  await page.goto("/login?school=al-noor");
  await page.getByRole("button", { name: "Super admin", exact: true }).click();
  await expect(page).toHaveURL(/\/platform$/);
}

const nav = (page: Page) => page.getByRole("navigation", { name: "Main menu" }).filter({ visible: true });
const noHorizontalScroll = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
const shot = (page: Page, name: string) =>
  page.screenshot({ path: `${SHOTS}/${name}-${(page.viewportSize()?.width ?? 0) >= 768 ? "desktop" : "360"}.png`, fullPage: true });

async function openDomainsSettings(page: Page) {
  if ((page.viewportSize()?.width ?? 0) < 768) {
    await page.getByTestId("shell-bottom-nav").getByRole("button", { name: "More" }).click();
  }
  await nav(page).getByRole("button", { name: /Settings/ }).click();
  await nav(page).getByRole("link", { name: "Domains", exact: true }).click();
  await expect(page).toHaveURL(/\/platform\/settings\/domains$/);
  await expect(page.getByRole("heading", { name: "Domain settings" })).toBeVisible();
}

test("domain settings: example, env vs saved, base change confirmation + backfill @desktop", async ({ page }) => {
  await signInSuperAdmin(page);
  await openDomainsSettings(page);
  await expect(page.getByText("fatimaschool.fslms.com", { exact: true })).toBeVisible();
  await expect(page.getByText("*.fslms.com", { exact: true })).toBeVisible();
  await expect(page.getByText(/Saved here: fslms\.com/)).toBeVisible();
  await expect(page.getByText(/SCHOOL_BASE_DOMAIN: schools\.example\.com/)).toBeVisible();
  await expect(page.getByText(/wildcard DNS record/i).first()).toBeVisible();
  await expect(page.getByText(/Vercel/).first()).toBeVisible();
  // No secret fields on this page.
  await expect(page.locator('input[type="password"]')).toHaveCount(0);
  expect(await noHorizontalScroll(page)).toBe(true);
  await shot(page, "01-settings");

  // Changing the base domain asks first, then reports the backfill.
  await page.getByLabel("Platform base domain").fill("fslms.pk");
  await expect(page.getByText("fatimaschool.fslms.pk", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Save domain settings" }).click();
  await expect(page.getByText("Change the platform base domain?")).toBeVisible();
  await shot(page, "02-settings-confirm");
  await page.getByRole("button", { name: "Yes, save and backfill" }).click();
  await expect(page.getByText(/6 school subdomain address\(es\) were created/)).toBeVisible();
  await expect(page.getByText(/Saved here: fslms\.pk/)).toBeVisible();
});

test("domain settings at 360px: no overflow, 44px save", async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 0) >= 768, "phone width");
  await signInSuperAdmin(page);
  await openDomainsSettings(page);
  await expect(page.getByText("fatimaschool.fslms.com", { exact: true })).toBeVisible();
  expect(await noHorizontalScroll(page)).toBe(true);
  const save = page.getByRole("button", { name: "Save domain settings" });
  await save.scrollIntoViewIfNeeded();
  expect((await save.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  await shot(page, "01-settings");
});

test("school domains: automatic subdomain, verify, activate with confirmation @desktop", async ({ page }) => {
  await signInSuperAdmin(page);
  await page.goto("/platform/schools/al-noor");
  await expect(page.getByRole("heading", { name: "Domains" })).toBeVisible();
  await expect(page.getByText("al-noor.fslms.com", { exact: true }).first()).toBeVisible();
  const pending = page.locator("li", { hasText: "portal.alnoor.edu.pk" });
  await expect(pending.getByText("Pending verification")).toBeVisible();
  expect(await noHorizontalScroll(page)).toBe(true);
  await shot(page, "03-school-domains");

  await pending.getByRole("button", { name: "Verify now" }).click();
  await expect(page.getByText(/Verified\. DNS ownership is proven for portal\.alnoor\.edu\.pk/)).toBeVisible();
  await expect(pending.getByText("Verified, not active")).toBeVisible();
  await shot(page, "04-school-domains-verified");

  await pending.getByRole("button", { name: "Activate", exact: true }).click();
  await expect(page.getByText(/Activate portal\.alnoor\.edu\.pk\?/)).toBeVisible();
  await page.getByRole("button", { name: "Yes, continue" }).click();
  await expect(page.getByText("portal.alnoor.edu.pk is now active.")).toBeVisible();
  await expect(pending.getByText("Active", { exact: true })).toBeVisible();
});

test("school domains at 360px: add custom domain shows one-time TXT + CNAME records", async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 0) >= 768, "phone width");
  await signInSuperAdmin(page);
  await page.goto("/platform/schools/al-noor");
  await expect(page.getByText("al-noor.fslms.com", { exact: true }).first()).toBeVisible();
  expect(await noHorizontalScroll(page)).toBe(true);
  await shot(page, "03-school-domains");

  await page.getByLabel("Custom domain").fill("portal.fatimaschool.com");
  await page.getByRole("button", { name: "Add custom domain" }).click();
  await expect(page.getByText("DNS records to create (shown once)")).toBeVisible();
  await expect(page.getByText("_fss-verify.portal.fatimaschool.com").first()).toBeVisible();
  await expect(page.getByText(/fss-verify=/).first()).toBeVisible();
  await expect(page.getByText("CNAME")).toBeVisible();
  await expect(page.getByTestId("domain-token")).toBeVisible();
  expect(await noHorizontalScroll(page)).toBe(true);
  await shot(page, "05-school-domains-add-verify");

  // Regenerate asks first (old token dies), then shows fresh records.
  const added = page.locator("li", { hasText: "portal.fatimaschool.com" });
  await page.getByRole("button", { name: "I have copied these records" }).click();
  await added.getByRole("button", { name: "Regenerate token" }).click();
  await expect(page.getByText(/Regenerate the verification token for portal\.fatimaschool\.com\?/)).toBeVisible();
  await page.getByRole("button", { name: "Yes, continue" }).click();
  await expect(page.getByText(/A new token was created for portal\.fatimaschool\.com/)).toBeVisible();
  await expect(page.getByTestId("domain-token")).toBeVisible();
});
