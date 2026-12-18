import { expect, host, test, watchPageErrors } from "./staging";

const AUTH_HOST_URL = /^https:\/\/auth\./u;
const HR_SIGN_IN = /^sign in to barrels hr$/iu;
const PROTECTED_PATHS = [
  "/",
  "/staging-journey-org/staff",
  "/staging-journey-org/me",
];

/**
 * Read-only journey: Barrels HR (apps/web/hr, hr.barrels.gd) for a signed-out
 * visitor. Every page except /signin, /auth/* and /api/health needs a session,
 * so each protected page hands the visitor to the Barrels sign-in. Until the
 * host launches, the Cloudflare edge redirects it to the homepage
 * (docs/ports.md); the journey then skips, with that reason, instead of failing.
 */
test.describe("Barrels HR, signed out", {
  tag: "@journey-hr-signed-out",
}, () => {
  for (const path of PROTECTED_PATHS) {
    test(`${path} sends a signed-out visitor to sign-in`, async ({
      page,
      stagingDomain,
    }) => {
      const errors = watchPageErrors(page);
      await page.goto(host(stagingDomain, "hr", path));
      const landed = new URL(page.url());
      test.skip(
        !(landed.hostname.startsWith("hr.") || AUTH_HOST_URL.test(page.url())),
        `hr.${stagingDomain} is not deployed yet (the edge sent the visit to ${landed.hostname})`
      );
      await expect(page).toHaveURL(AUTH_HOST_URL);
      await expect(
        page.getByRole("heading", { level: 1, name: HR_SIGN_IN })
      ).toBeVisible();
      expect(errors).toEqual([]);
    });
  }
});
