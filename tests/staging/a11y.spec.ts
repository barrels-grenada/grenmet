import AxeBuilder from "@axe-core/playwright";
import { expectNone, expectUrl } from "./signed-in-safe";
import { appUrl, expect, host, signInWithPassword, test } from "./staging";

/**
 * Automated WCAG 2.1 A/AA checks (axe-core) on the pages the public and staff
 * reach first. Automation finds roughly a third of WCAG issues; it does not
 * replace a manual keyboard and screen-reader pass.
 */
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const PAGES = [
  ["weather homepage", "weather", "/"],
  ["weather alerts", "weather", "/alerts"],
  ["issued forecasts", "weather", "/weather/issued"],
  ["sign-in", "auth", "/"],
] as const;

for (const [name, app, path] of PAGES) {
  test(`${name} has no WCAG 2.1 A/AA violations axe can find`, async ({
    page,
    stagingDomain,
  }) => {
    await page.goto(host(stagingDomain, app, path));
    await page.waitForLoadState("networkidle");
    const results = await new AxeBuilder({ page })
      .withTags(WCAG_TAGS)
      .analyze();
    const summary = results.violations.map(
      (violation) =>
        `${violation.id} (${violation.impact}), ${violation.nodes.length} element(s)`
    );
    expectNone(summary, "axe found WCAG violations");
  });
}

/**
 * The GMS/GAA and Barrels sites a signed-out visitor can open (#2904), in both
 * themes. Read-only: public pages only. The staff portal, the cap desk, the
 * gmsdash data pages and the admin console sit behind sign-in, so they are not
 * here; they need the throwaway journeys stack, not staging.
 *
 * Only serious and critical findings fail. Moderate and minor ones are
 * attached to the test as annotations so they stay visible without turning a
 * staging deploy red.
 */
const BLOCKING_IMPACTS = new Set(["serious", "critical"]);
const SITE_PAGES = [
  ["cap home", "cap", "/"],
  ["cap history", "cap", "/history"],
  ["cap feeds", "cap", "/feeds"],
  ["cap about", "cap", "/about"],
  ["gmspro home", "gmspro", "/"],
  ["gmspro sign-in", "gmspro", "/signin?sign_in=expired"],
  ["admin sign-in", "admin", "/signin?sign_in=expired"],
  ["docs home", "docs", "/"],
  ["signal home", "signal", "/"],
  ["signal about", "signal", "/about"],
  ["mbia home", "mbia", "/"],
  ["mbia contact", "mbia", "/contact"],
  ["mbia privacy", "mbia", "/privacy"],
] as const;
const ACCESS_HOST = /cloudflareaccess\.com/u;
/**
 * Apps expected to sit behind Cloudflare Access on staging (admin, per
 * docs/deployment.md). These skip, with the reason. Any other app that
 * redirects to Access fails: it means a public page was put behind a gate.
 */
const BEHIND_ACCESS = new Set<string>(["admin"]);

for (const colorScheme of ["light", "dark"] as const) {
  // @staging-only: most of these sites (gmsdash, admin, docs, Signal, MBIA) are not in the journeys stack.
  test.describe(`maintained sites (${colorScheme})`, {
    tag: "@staging-only",
  }, () => {
    for (const [name, app, path] of SITE_PAGES) {
      test(`${name} has no serious or critical axe violations`, async ({
        page,
        stagingDomain,
      }, testInfo) => {
        await page.emulateMedia({ colorScheme });
        await page.goto(host(stagingDomain, app, path));
        const redirectedToAccess = ACCESS_HOST.test(page.url());
        test.skip(
          redirectedToAccess && BEHIND_ACCESS.has(app),
          `${app} is behind Cloudflare Access and the journeys hold no service token for it: accepted exception (#4343, docs/testing.md)`
        );
        expect(
          redirectedToAccess,
          "an app redirected to Cloudflare Access but is not expected to be gated"
        ).toBe(false);
        await page.waitForLoadState("networkidle");
        // None of these six apps boots a theme or sets a .dark class (the
        // theme boot is in gms, gaa-admin, bookings and admin-kit only), so a
        // visitor's dark mode is the device setting alone. Forcing the class
        // would test a state nobody reaches. Assert the emulation took effect
        // so a dark run can never silently be a light one.
        await expect
          .poll(
            async () =>
              (await page.evaluate(
                () => matchMedia("(prefers-color-scheme: dark)").matches
              )) ===
              (colorScheme === "dark")
          )
          .toBe(true);
        const results = await new AxeBuilder({ page })
          .withTags(WCAG_TAGS)
          .analyze();
        const describe = (violation: (typeof results.violations)[number]) =>
          `${violation.id} (${violation.impact}), ${violation.nodes.length} element(s)`;
        for (const violation of results.violations) {
          if (!BLOCKING_IMPACTS.has(violation.impact ?? "")) {
            testInfo.annotations.push({
              type: "axe-minor",
              description: describe(violation),
            });
          }
        }
        expectNone(
          results.violations
            .filter((violation) => BLOCKING_IMPACTS.has(violation.impact ?? ""))
            .map(describe),
          "axe found blocking WCAG violations"
        );
      });
    }
  });
}

/**
 * Signed-in account pages (#2633), in both themes. They need the staging test
 * account and skip, with a reason, until STAGING_E2E_EMAIL and
 * STAGING_E2E_PASSWORD are set.
 */
const ACCOUNT_PAGES = [
  ["account home", "/"],
  ["account apps", "/apps"],
  ["account tickets", "/tickets"],
] as const;
const ACCOUNT_HOST = appUrl("account", { loose: true });

test.describe("signed-in account pages", () => {
  test.describe.configure({ mode: "serial" });

  for (const colorScheme of ["light", "dark"] as const) {
    test(`account pages have no WCAG 2.1 A/AA violations axe can find (${colorScheme})`, async ({
      page,
      account,
      requireAccount,
      stagingDomain,
    }) => {
      // The release gate fails without the account instead of skipping (#3436).
      if (!account && requireAccount) {
        throw new Error(
          "STAGING_E2E_EMAIL and STAGING_E2E_PASSWORD are required in this run"
        );
      }
      test.skip(
        !account,
        "STAGING_E2E_EMAIL and STAGING_E2E_PASSWORD are not set (skipped locally; the release gate fails, #4343)"
      );
      if (!account) return;
      await page.emulateMedia({ colorScheme });
      await page.goto(host(stagingDomain, "account"));
      await signInWithPassword(page, account);
      await expectUrl(page, ACCOUNT_HOST, { timeout: 30_000 });

      for (const [, path] of ACCOUNT_PAGES) {
        await page.goto(host(stagingDomain, "account", path));
        await page.waitForLoadState("networkidle");
        const results = await new AxeBuilder({ page })
          .withTags(WCAG_TAGS)
          .analyze();
        const summary = results.violations.map(
          (violation) =>
            `${violation.id} (${violation.impact}), ${violation.nodes.length} element(s)`
        );
        expectNone(summary, "axe found WCAG violations on an account page");
      }
    });
  }
});
