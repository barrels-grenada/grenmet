import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

// Requires: pnpm dev:web:gms running (FastAPI from pnpm start for live data).

const ANY_TITLE = /\S/u;
// With and without a last update to name.
const STOPPED = /has stopped updating|still can't read the warnings/u;
const PAGES = [
  { name: "home", path: "/" },
  { name: "alerts", path: "/alerts" },
  { name: "about", path: "/about" },
];

for (const { name, path } of PAGES) {
  test(`${name} page renders its landmarks without errors`, {
    // The home page is the smoke journey; the other pages run in the full set.
    tag: name === "home" ? "@smoke" : [],
  }, async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));

    const response = await page.goto(path, { waitUntil: "domcontentloaded" });

    expect(response?.status()).toBe(200);
    await expect(page).toHaveTitle(ANY_TITLE);
    await expect(page.getByRole("main")).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByText("Application error")).toHaveCount(0);
    expect(pageErrors).toEqual([]);
  });
}

// Automated WCAG 2.1 A/AA check (axe-core) on the public pages. Automation finds
// roughly a third of WCAG issues; it does not replace a manual keyboard pass.
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
for (const { name, path } of PAGES) {
  test(`${name} page has no WCAG 2.1 A/AA violations axe can find`, async ({
    page,
  }) => {
    await page.goto(path, { waitUntil: "domcontentloaded" });
    await page.waitForLoadState("networkidle");
    const results = await new AxeBuilder({ page })
      .withTags(WCAG_TAGS)
      .analyze();
    const summary = results.violations.map(
      (violation) =>
        `${violation.id} (${violation.impact}): ${violation.help}, ${violation.nodes.length} element(s), e.g. ${violation.nodes[0]?.target.join(" ")}`
    );
    expect(summary).toEqual([]);
  });
}

for (const path of ["/this-page-does-not-exist", "/alerts/zz/yy"]) {
  test(`missing page ${path} is rendered on the server with status 404`, async ({
    request,
  }) => {
    // Fetch the HTML without running any script: the not-found page must be in
    // the document itself, not an empty error shell filled in by JavaScript.
    const response = await request.get(path);
    expect(response.status()).toBe(404);
    const html = await response.text();
    expect(html).not.toContain('id="__next_error__"');
    expect(html).toContain("Page not found");
  });
}

test("a missing CMS item is never an empty document", async ({ request }) => {
  // Fetch the HTML without running any script. With a CMS configured the
  // proxy answers 404 with the not-found page in the document itself; with no
  // CMS reachable the page says the article cannot be retrieved. Either way
  // the server sends real content, never Next's empty error shell.
  const response = await request.get("/explore/news/no-such-story-e2e-check");
  const html = await response.text();
  expect(html).not.toContain('id="__next_error__"');
  if (response.status() === 404) {
    expect(html).toContain("Page not found");
  } else {
    expect(response.status()).toBe(200);
    expect(html).toContain("cannot be retrieved right now");
  }
});

test("the notice of a page without an answer stays in view on a phone", {
  tag: "@smoke",
}, async ({ page }) => {
  await page.setViewportSize({ height: 700, width: 390 });
  await page.clock.install();
  await page.route("**/api/alerts/version", (route) => route.abort());
  await page.goto("/", { waitUntil: "domcontentloaded" });
  const notice = page.getByRole("status").filter({ hasText: STOPPED });
  // Each step lets the page ask again; it speaks after half a minute.
  await expect(async () => {
    await page.clock.runFor(5000);
    await expect(notice).toBeVisible({ timeout: 500 });
  }).toPass();

  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect(notice).toBeInViewport({ ratio: 1 });
  expect((await notice.boundingBox())?.y).toBeLessThan(20);
  // The masthead makes way, so the page keeps its room.
  await expect(page.getByRole("banner")).not.toBeInViewport();
});
