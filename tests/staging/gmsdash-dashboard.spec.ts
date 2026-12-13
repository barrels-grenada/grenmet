import { GMSDASH_ACCESS_USE } from "./access-headers";
import {
  expect,
  host,
  signInThroughApp,
  test,
  watchPageErrors,
} from "./staging";

// gmsdash.staging sits behind Cloudflare Access (#3638): send the service token
// to that host only, and record no trace, screenshot or video (access-headers.ts).
test.use(GMSDASH_ACCESS_USE);

/**
 * Read-only journey (#2902): a signed-in member of an organisation opens the
 * GMS Dashboard home and sees their organisations. Nothing is requested or
 * changed.
 */

const DASHBOARD_HEADING = /^gms dashboard$/iu;
const ORGANISATIONS_HEADING = /^your organisations$/iu;
const RAW_GUIDANCE_NOTE = /raw model guidance/iu;
const ERROR_BOUNDARY = /something went wrong/iu;

test.describe("GMS Dashboard home", {
  tag: "@journey-gmsdash-dashboard",
}, () => {
  test("a signed-in member opens the dashboard and sees the organisations section", async ({
    page,
    account,
    requireAccount,
    stagingDomain,
  }) => {
    // The release gate sets STAGING_REQUIRE_ACCOUNT=1: a missing account is a
    // failure there, never a skip that lets an unverified tree pass (#3436).
    if (!account && requireAccount) {
      throw new Error(
        "STAGING_E2E_EMAIL and STAGING_E2E_PASSWORD are required in this run"
      );
    }
    test.skip(
      !account,
      "STAGING_E2E_EMAIL and STAGING_E2E_PASSWORD are not set"
    );
    if (!account) return;
    const errors = watchPageErrors(page);

    await signInThroughApp(page, account, stagingDomain, "gmsdash", "/signin");

    const response = await page.goto(host(stagingDomain, "gmsdash", "/"));
    expect(response?.status()).toBeLessThan(400);
    await expect(
      page.getByRole("heading", { level: 1, name: DASHBOARD_HEADING })
    ).toBeVisible();
    await expect(
      page.getByRole("note").filter({ hasText: RAW_GUIDANCE_NOTE })
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { level: 2, name: ORGANISATIONS_HEADING })
    ).toBeVisible();
    await expect(page.getByText(ERROR_BOUNDARY)).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});
