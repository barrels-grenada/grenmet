import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

// Automated WCAG 2.1 A/AA checks (axe-core) on the public weather pages, in both
// colour schemes (#3190, slice 1). Serious and critical findings fail, the same
// rule as tests/staging/a11y.spec.ts (#3189); moderate and minor ones are
// attached as annotations. Automation finds roughly a third of WCAG issues; it
// does not replace a manual keyboard and screen-reader pass.

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const BLOCKING_IMPACTS = new Set(["serious", "critical"]);
const PAGES = [
  { name: "home", path: "/" },
  { name: "alerts", path: "/alerts" },
  { name: "about", path: "/about" },
  { name: "5-day forecast", path: "/weather/5-day" },
  { name: "conditions", path: "/weather/conditions" },
  { name: "issued forecasts", path: "/weather/issued" },
  { name: "marine forecast", path: "/marine/forecast" },
  { name: "aviation service", path: "/services/aviation" },
  { name: "rainfall climate", path: "/climate/rainfall" },
  { name: "glossary", path: "/explore/glossary" },
  { name: "accessibility statement", path: "/accessibility" },
  { name: "search", path: "/search" },
];

const describeViolation = (violation: {
  id: string;
  impact?: string | null;
  help: string;
  nodes: { target: unknown[] }[];
}) =>
  `${violation.id} (${violation.impact}): ${violation.help}, ${violation.nodes.length} element(s), e.g. ${violation.nodes[0]?.target.join(" ")}`;

// The theme boot (packages/theme) reads the theme_mode cookie, not the device
// setting alone, and the public site opens in light. The dark run sets the
// cookie a visitor's switch writes, and asserts the dark class, so a dark run
// can never silently be a light one.
const THEME_COOKIE = "theme_mode";

test.describe("weather pages accessibility", {
  tag: "@journey-gms-weather-a11y",
}, () => {
  for (const colorScheme of ["light", "dark"] as const) {
    test.describe(`weather pages (${colorScheme})`, () => {
      test.use({ colorScheme });

      for (const { name, path } of PAGES) {
        test(`${name} has no serious or critical axe violations`, async ({
          page,
          context,
        }, testInfo) => {
          const baseURL = testInfo.project.use.baseURL;
          if (colorScheme === "dark") {
            await context.addCookies([
              { name: THEME_COOKIE, value: "dark", url: baseURL },
            ]);
          }
          await page.goto(path, { waitUntil: "domcontentloaded" });
          await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
          const isDark = await page.evaluate(() =>
            document.documentElement.classList.contains("dark")
          );
          expect(isDark).toBe(colorScheme === "dark");
          const results = await new AxeBuilder({ page })
            .withTags(WCAG_TAGS)
            .analyze();
          for (const violation of results.violations) {
            if (!BLOCKING_IMPACTS.has(violation.impact ?? "")) {
              testInfo.annotations.push({
                type: "axe-minor",
                description: describeViolation(violation),
              });
            }
          }
          expect(
            results.violations
              .filter((violation) =>
                BLOCKING_IMPACTS.has(violation.impact ?? "")
              )
              .map(describeViolation)
          ).toEqual([]);
        });
      }
    });
  }
});
