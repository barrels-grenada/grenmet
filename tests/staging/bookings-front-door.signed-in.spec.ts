import { expectUrl } from "./signed-in-safe";
import { appUrl, expect, host, signInWithPassword, test } from "./staging";

/**
 * Read-only journey (#3611, ADR-0086): signing in to Bookings goes out to the
 * auth front door and comes back to the studio with a Bookings session. Skipped,
 * with a reason, until STAGING_E2E_EMAIL and STAGING_E2E_PASSWORD are set.
 */

const AUTH_HOST = appUrl("auth");
const BOOKINGS_STUDIO = appUrl("bookings", { path: "/studio" });
const ERROR_BOUNDARY = /something went wrong/iu;

test.describe("Bookings, signed in through the front door", {
  tag: "@journey-bookings-front-door-signed-in",
}, () => {
  test("a person signs in to Bookings through auth and returns to the studio", async ({
    page,
    account,
    requireAccount,
    stagingDomain,
  }) => {
    // The release gate sets STAGING_REQUIRE_ACCOUNT=1: a missing account fails.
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

    await page.goto(host(stagingDomain, "bookings", "/studio"));
    await expectUrl(page, AUTH_HOST);
    await signInWithPassword(page, account);
    await expectUrl(page, BOOKINGS_STUDIO, { timeout: 30_000 });
    await expect(page.getByRole("main")).toBeVisible();
    await expect(page.getByText(ERROR_BOUNDARY)).toHaveCount(0);
    const cookies = await page
      .context()
      .cookies(host(stagingDomain, "bookings", "/"));
    expect(
      cookies.some((cookie) =>
        ["__Host-bookings_session", "bookings_session"].includes(cookie.name)
      )
    ).toBe(true);
  });
});
