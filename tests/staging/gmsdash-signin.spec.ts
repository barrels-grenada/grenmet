import { GMSDASH_ACCESS_USE } from "./access-headers";
import { expect, host, test } from "./staging";

// gmsdash.staging sits behind Cloudflare Access (#3638): send the service token
// to that host only, and record no trace, screenshot or video (access-headers.ts).
test.use(GMSDASH_ACCESS_USE);

/**
 * Read-only journey (#2902): the GMS Dashboard sign-in entry. A visitor with no
 * account who opens /signin is handed to the Barrels sign-in, not shown a form
 * of its own. No account is needed, so this journey always runs.
 */

const AUTH_HOST_URL = /^https:\/\/auth\./u;

test.describe("GMS Dashboard, sign-in entry", {
  tag: "@journey-gmsdash-signin",
}, () => {
  test("/signin hands a signed-out visitor to the Barrels sign-in", async ({
    page,
    stagingDomain,
  }) => {
    await page.goto(host(stagingDomain, "gmsdash", "/signin"));
    await expect(page).toHaveURL(AUTH_HOST_URL);
  });
});
