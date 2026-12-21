import { requireAdminTestAccount } from "./admin";
import { expectNoPageErrors, expectUrl } from "./signed-in-safe";
import {
  appUrl,
  expect,
  host,
  signInWithPassword,
  test,
  watchPageErrors,
} from "./staging";

const AUTH_HOST_URL = appUrl("auth");
const ADMIN_HOST_URL = appUrl("admin");
const OVERVIEW_HEADING = /^overview$/iu;
const ERROR_BOUNDARY = /something went wrong/iu;

/**
 * Read-only journey (#2902): the admin console's sign-in. A signed-out visitor
 * is handed to the Barrels sign-in; an admin comes back to the console
 * overview. Skipped, with a reason, until STAGING_ADMIN_EMAIL and
 * STAGING_ADMIN_PASSWORD are set (owner step, see the pull request).
 */
test.describe("Admin console, sign-in", {
  // @staging-only: the admin console (3012) is not in the journeys stack and sits behind Access on staging.
  tag: ["@journey-admin-sign-in", "@staging-only"],
}, () => {
  test("an admin signs in through the auth hand-off and reaches the overview", async ({
    page,
    adminAccount,
    requireAdminAccount,
    stagingDomain,
  }) => {
    if (!requireAdminTestAccount(adminAccount, requireAdminAccount)) return;
    const errors = watchPageErrors(page);
    await page.goto(host(stagingDomain, "admin"));
    await expectUrl(page, AUTH_HOST_URL);
    await signInWithPassword(page, adminAccount);
    await expectUrl(page, ADMIN_HOST_URL, { timeout: 30_000 });
    await expect(
      page.getByRole("heading", { level: 1, name: OVERVIEW_HEADING })
    ).toBeVisible();
    await expect(page.getByText(ERROR_BOUNDARY)).toHaveCount(0);
    expectNoPageErrors(errors);
  });
});
