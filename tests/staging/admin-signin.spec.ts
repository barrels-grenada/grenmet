import { appUrl, expect, host, test } from "./staging";

/**
 * Read-only journey (#2902): the admin console's sign-in entry. A visitor with no
 * account who opens /signin is handed to the Barrels sign-in, not shown a form
 * of its own. No account is needed, so this journey always runs.
 */

const AUTH_HOST_URL = appUrl("auth");

test.describe("Admin console, sign-in entry", {
  // @staging-only: the admin console (3012) is not in the journeys stack and sits behind Access on staging.
  tag: ["@journey-admin-signin", "@staging-only"],
}, () => {
  test("/signin hands a signed-out visitor to the Barrels sign-in", async ({
    page,
    stagingDomain,
  }) => {
    await page.goto(host(stagingDomain, "admin", "/signin"));
    await expect(page).toHaveURL(AUTH_HOST_URL);
  });
});
