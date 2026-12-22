import { METEOGRAM_HEADING } from "./app-words";
import { appUrl, expect, host, test } from "./staging";

const AUTH_HOST_URL = appUrl("auth");

/**
 * Read-only journey (#2902): the permission-denial path of GMS Pro.
 * A signed-out visitor is sent to sign-in before any meteogram loads. No
 * account is needed, so this journey always runs.
 */

test.describe("GMS Pro, signed out", {
  // @staging-only: gmsdash (3013) is a Cloudflare Worker behind Access on staging, not in the journeys stack.
  tag: ["@journey-gmsdash-signed-out", "@staging-only"],
}, () => {
  test("a signed-out visitor is sent to sign-in instead of a meteogram", async ({
    page,
    stagingDomain,
  }) => {
    await page.goto(host(stagingDomain, "gmspro", "/meteogram"));
    await expect(page).toHaveURL(AUTH_HOST_URL);
    await expect(
      page.getByRole("heading", { level: 1, name: METEOGRAM_HEADING })
    ).toHaveCount(0);
  });
});
