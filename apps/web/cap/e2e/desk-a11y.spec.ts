import type { BrowserContext } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { blockingAxeViolations } from "../../../../tests/kit/axe";
import { deskContext } from "./desk-session";

// Automated WCAG 2.1 A/AA checks (axe-core) on the signed-in CAP desk pages
// (#3190). Read-only: the seeded staff account opens each page on the
// browser-journeys stack and nothing is created or changed. The desk has no dark
// scheme (no theme boot in this app), so there is one run per page.

const PAGES = [
  { name: "warning board", path: "/desk" },
  { name: "new warning", path: "/desk/new" },
  { name: "areas", path: "/desk/areas" },
  { name: "audit", path: "/desk/audit" },
  { name: "escalations", path: "/desk/escalations" },
  { name: "feeds", path: "/desk/feeds" },
  { name: "import", path: "/desk/import" },
  { name: "integrations", path: "/desk/integrations" },
  { name: "matrix", path: "/desk/matrix" },
  { name: "profiles", path: "/desk/profiles" },
  { name: "settings", path: "/desk/settings" },
  { name: "statistics", path: "/desk/statistics" },
];

test.describe("CAP desk accessibility", {
  tag: ["@journey-cap-desk-a11y", "@smoke"],
}, () => {
  // Sign in once per worker. Twelve separate logins would exceed the API's
  // ten-per-minute limit before the last pages could be checked.
  let context: BrowserContext | null = null;
  test.beforeAll(async ({ browser }) => {
    context = await deskContext(browser);
  });
  test.afterAll(async () => {
    await context?.close();
  });

  async function checkPage(path: string) {
    test.skip(!context, "Not the browser-journeys API (fails in CI, #4342).");
    if (!context) return;
    const page = await context.newPage();
    try {
      await page.goto(path, { waitUntil: "domcontentloaded" });
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      expect(await blockingAxeViolations(page, test.info())).toEqual([]);
    } finally {
      await page.close();
    }
  }

  for (const { name, path } of PAGES) {
    test(`${name} has no serious or critical axe violations`, () =>
      checkPage(path));
  }
});
