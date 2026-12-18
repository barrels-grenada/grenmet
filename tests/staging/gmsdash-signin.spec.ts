import { appUrl, expect, host, test } from "./staging";

/**
 * Read-only journey (#2902): GMS Pro sign-in entry. A visitor with no
 * account who opens /signin is handed to the Barrels sign-in, not shown a form
 * of its own. No account is needed, so this journey always runs.
 */

const AUTH_HOST_URL = appUrl("auth");

test.describe("GMS Pro, sign-in entry", {
  // @staging-only: gmsdash (3013) is a Cloudflare Worker behind Access on staging, not in the journeys stack.
  tag: ["@journey-gmsdash-signin", "@staging-only"],
}, () => {
  test("/signin hands a signed-out visitor to the Barrels sign-in", async ({
    page,
    stagingDomain,
  }) => {
    await page.goto(host(stagingDomain, "gmsdash", "/signin"));
    await expect(page).toHaveURL(AUTH_HOST_URL);
  });
});
