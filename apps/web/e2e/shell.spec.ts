import { expect, test, type Page } from "@playwright/test";

// Phase 0A slice 1: app shell, white-label, mock login. Data comes from mocks/tenants.ts.
// Tests tagged @desktop also run in the desktop project; everything runs at 360x800.

const SCHOOLS = {
  "al-noor": "Al-Noor Public School",
  "city-grammar": "City Grammar School",
} as const;
type Slug = keyof typeof SCHOOLS;

async function signIn(page: Page, slug: Slug, roleLabel: string) {
  await page.goto(`/login?school=${slug}`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(SCHOOLS[slug]);
  await page.getByRole("button", { name: roleLabel, exact: true }).click();
  await expect(page.locator("header")).toBeVisible(); // wait until the sign-in cookie is set
}

// Grouped sidebar (UI shell): on phones the menu lives in a drawer and each
// group expands on click, so open both before reading the links. The parent
// portal keeps its pill row / bottom bar and has no drawer button.
async function menuLinks(page: Page) {
  const open = page.getByRole("button", { name: "Open menu" });
  if (await open.isVisible()) await open.click();
  const nav = page.getByRole("navigation", { name: "Main menu" }).filter({ visible: true });
  // Expanding one group shifts the rest, so always click the first closed one.
  while ((await nav.getByRole("button", { expanded: false }).count()) > 0) {
    await nav.getByRole("button", { expanded: false }).first().click();
  }
  return nav.getByRole("link");
}

test("signed-out visitor is sent to /login @desktop", async ({ page }) => {
  for (const path of ["/", "/admin", "/teacher", "/parent", "/platform"]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/login$/);
  }
});

// Expected menus follow the mock modules: City Grammar has fees off. Announcements also need
// their feature flag (M5), which the mock prototype never has, so no menu shows them.
const CASES: { slug: Slug; role: string; url: RegExp; items: string[] }[] = [
  { slug: "al-noor", role: "School admin", url: /\/admin$/, items: ["Dashboard", "Students", "Attendance", "Fees", "Settings"] },
  { slug: "al-noor", role: "Accountant", url: /\/admin$/, items: ["Dashboard", "Students", "Fees"] },
  { slug: "al-noor", role: "Teacher", url: /\/teacher$/, items: ["Home", "Attendance"] },
  { slug: "al-noor", role: "Parent", url: /\/parent$/, items: ["Home", "Attendance", "Fees"] },
  { slug: "city-grammar", role: "School admin", url: /\/admin$/, items: ["Dashboard", "Students", "Attendance", "Settings"] },
  { slug: "city-grammar", role: "Accountant", url: /\/admin$/, items: ["Dashboard", "Students"] },
  { slug: "city-grammar", role: "Teacher", url: /\/teacher$/, items: ["Home", "Attendance"] },
  { slug: "city-grammar", role: "Parent", url: /\/parent$/, items: ["Home", "Attendance"] },
];

for (const c of CASES) {
  test(`${c.role} at ${c.slug}: right area, school and menu @desktop`, async ({ page }) => {
    await signIn(page, c.slug, c.role);
    await expect(page).toHaveURL(c.url);
    await expect(page.locator("header")).toContainText(SCHOOLS[c.slug]);
    await expect(page.locator("header")).toContainText(`Signed in as ${c.role}`);
    await expect(await menuLinks(page)).toHaveText(c.items);
  });
}

test("super admin lands in the neutral platform console", async ({ page }) => {
  await signIn(page, "al-noor", "Super admin");
  await expect(page).toHaveURL(/\/platform$/);
  await expect(page.locator("header")).toContainText("Platform console");
  await expect(page.locator("header")).not.toContainText(SCHOOLS["al-noor"]);
  await expect(await menuLinks(page)).toHaveText(["Home", "Schools", "All schools", "Add a school", "Feature flags", "Settings", "Domains"]);
});

test("a module that is off is not reachable by URL", async ({ page }) => {
  await signIn(page, "city-grammar", "School admin");
  await page.goto("/admin/fees");
  await expect(page.getByText("Page not found")).toBeVisible();
});

test("wrong-role area redirects to /login", async ({ page }) => {
  await signIn(page, "al-noor", "Teacher");
  await expect(page).toHaveURL(/\/teacher$/);
  for (const path of ["/admin", "/parent", "/platform"]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/login$/);
  }

  await signIn(page, "al-noor", "Accountant");
  await page.goto("/admin/settings");
  await expect(page.getByText("Page not found")).toBeVisible();
});

test("school switcher shows the new school straight away and sign-in lands there @desktop", async ({ page }) => {
  await page.goto("/login?school=al-noor");
  await page.getByRole("link", { name: SCHOOLS["city-grammar"] }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(SCHOOLS["city-grammar"]);
  await expect(page.getByRole("link", { name: SCHOOLS["city-grammar"] })).toHaveAttribute("aria-current", "true");
  await page.getByRole("button", { name: "School admin", exact: true }).click();
  await expect(page.locator("header")).toContainText(SCHOOLS["city-grammar"]);

  // Sign out lives in the pinned sidebar footer (drawer on phones).
  const openMenu = page.getByRole("button", { name: "Open menu" });
  if (await openMenu.isVisible()) await openMenu.click();
  await page.getByTestId("shell-sidebar-footer").filter({ visible: true }).getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.getByRole("link", { name: SCHOOLS["al-noor"] }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(SCHOOLS["al-noor"]);
  await page.getByRole("button", { name: "Teacher", exact: true }).click();
  await expect(page.locator("header")).toContainText(SCHOOLS["al-noor"]);
});

test("switching school signs the user out", async ({ page }) => {
  await signIn(page, "al-noor", "School admin");
  await page.goto("/admin?school=city-grammar");
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(SCHOOLS["city-grammar"]);
});

// Regression: in the production build, prefetching the switcher links used to switch school.
for (const slug of Object.keys(SCHOOLS) as Slug[]) {
  test(`waiting on /login keeps ${slug}`, async ({ page, context }) => {
    await page.goto(`/login?school=${slug}`);
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(2000);
    const cookie = (await context.cookies()).find((c) => c.name === "fss_school");
    expect(cookie?.value).toBe(slug);
    await page.getByRole("button", { name: "School admin", exact: true }).click();
    await expect(page.locator("header")).toContainText(SCHOOLS[slug]);
  });
}

test("per-school manifest; unknown slug is 404", async ({ request }) => {
  for (const [slug, name] of Object.entries(SCHOOLS)) {
    const res = await request.get(`/manifest/${slug}`);
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"]).toContain("application/manifest+json");
    const body = await res.json();
    expect(body.name).toBe(name);
    expect(body.start_url).toBe(`/?school=${slug}`);
  }
  expect((await request.get("/manifest/no-such-school")).status()).toBe(404);
});

test("no horizontal scroll at 360px", async ({ page }) => {
  const pages: [Slug, string, string[]][] = [
    ["al-noor", "School admin", ["/admin", "/admin/settings"]],
    ["city-grammar", "School admin", ["/admin"]],
    ["al-noor", "Parent", ["/parent"]],
    ["city-grammar", "Teacher", ["/teacher"]],
    ["al-noor", "Super admin", ["/platform"]],
  ];
  for (const [slug, role, paths] of pages) {
    await page.goto(`/login?school=${slug}`);
    expect(await hasHorizontalScroll(page), `/login (${slug})`).toBe(false);
    await page.getByRole("button", { name: role, exact: true }).click();
    await expect(page.locator("header")).toBeVisible();
    for (const path of paths) {
      await page.goto(path);
      await expect(page.locator("header")).toBeVisible();
      expect(await hasHorizontalScroll(page), `${path} (${slug}, ${role})`).toBe(false);
    }
  }
});

function hasHorizontalScroll(page: Page) {
  return page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
}
