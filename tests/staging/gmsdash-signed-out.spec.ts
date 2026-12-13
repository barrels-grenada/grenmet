import { GMSDASH_ACCESS_USE } from "./access-headers";
import { expect, host, test } from "./staging";

// gmsdash.staging sits behind Cloudflare Access (#3638): send the service token
// to that host only, and record no trace, screenshot or video (access-headers.ts).
test.use(GMSDASH_ACCESS_USE);

const AUTH_HOST_URL = /^https:\/\/auth\./u;

/**
 * Read-only journey (#2902): the permission-denial path of the GMS Dashboard.
 * A signed-out visitor is sent to sign-in before any meteogram loads. No
 * account is needed, so this journey always runs.
 */

const METEOGRAM_HEADING = /^meteogram$/iu;

test.describe("GMS Dashboard, signed out", {
  tag: "@journey-gmsdash-signed-out",
}, () => {
  test("a signed-out visitor is sent to sign-in instead of a meteogram", async ({
    page,
    stagingDomain,
  }) => {
    await page.goto(host(stagingDomain, "gmsdash", "/meteogram"));
    await expect(page).toHaveURL(AUTH_HOST_URL);
    await expect(
      page.getByRole("heading", { level: 1, name: METEOGRAM_HEADING })
    ).toHaveCount(0);
  });
});
