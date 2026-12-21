import { expectNoPageErrors, expectUrl } from "./signed-in-safe";
import {
  appUrl,
  expect,
  host,
  signInWithPassword,
  test,
  watchPageErrors,
} from "./staging";

const AUTH_HOST = appUrl("auth", { loose: true });
const PORTAL_HOST = appUrl("gms", { loose: true });
const FORECASTS_HEADING = /^forecasts$/iu;
const ERROR_BOUNDARY = /something went wrong/iu;

/**
 * Read-only journey (#2902): a staff member signs in to the GMS portal and
 * opens the forecasts desk. Nothing is drafted, issued or published. Skipped,
 * with a reason, until STAGING_E2E_EMAIL and STAGING_E2E_PASSWORD are set; the
 * release gate fails instead (STAGING_REQUIRE_ACCOUNT=1), as the other
 * signed-in journeys do.
 */
test.describe("GMS portal, forecasts desk", {
  tag: "@journey-gms-forecasts-desk",
}, () => {
  test("a staff member signs in and opens the forecasts desk", async ({
    page,
    account,
    requireAccount,
    stagingDomain,
  }) => {
    if (!account && requireAccount) {
      throw new Error(
        "STAGING_E2E_EMAIL and STAGING_E2E_PASSWORD are required in this run"
      );
    }
    test.skip(
      !account,
      "STAGING_E2E_EMAIL and STAGING_E2E_PASSWORD are not set (#4343, review by 2027-01-31)"
    );
    if (!account) return;
    const errors = watchPageErrors(page);
    await page.goto(host(stagingDomain, "gms"));
    await expectUrl(page, AUTH_HOST);
    await signInWithPassword(page, account);
    await expectUrl(page, PORTAL_HOST, { timeout: 30_000 });

    const response = await page.goto(
      host(stagingDomain, "gms", "/wxproducts/fcsts")
    );
    expect(response?.status()).toBeLessThan(400);
    await expect(
      page.getByRole("heading", { level: 1, name: FORECASTS_HEADING })
    ).toBeVisible();
    await expect(page.getByText(ERROR_BOUNDARY)).toHaveCount(0);
    expectNoPageErrors(errors);
  });
});
