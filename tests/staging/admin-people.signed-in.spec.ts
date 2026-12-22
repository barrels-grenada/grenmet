import { openAdminConsole, requireAdminTestAccount } from "./admin";
import { ERROR_BOUNDARY, PEOPLE_HEADING } from "./app-words";
import { expectNoPageErrors } from "./signed-in-safe";
import { expect, test, watchPageErrors } from "./staging";

/**
 * Read-only journey (#2902): an admin opens People, the admin console's
 * list of users, and sees the page with no error. Skipped, with a reason,
 * until STAGING_ADMIN_EMAIL and STAGING_ADMIN_PASSWORD are set.
 */
test.describe("Admin console, people", {
  // @staging-only: the admin console (3012) is not in the journeys stack and sits behind Access on staging.
  tag: ["@journey-admin-people", "@staging-only"],
}, () => {
  test("an admin opens the people list", async ({
    page,
    adminAccount,
    requireAdminAccount,
    stagingDomain,
  }) => {
    if (!requireAdminTestAccount(adminAccount, requireAdminAccount)) return;
    const errors = watchPageErrors(page);
    await openAdminConsole(page, adminAccount, stagingDomain, "/people");
    await expect(
      page.getByRole("heading", { level: 1, name: PEOPLE_HEADING })
    ).toBeVisible();
    await expect(page.getByRole("main")).toBeVisible();
    await expect(page.getByText(ERROR_BOUNDARY)).toHaveCount(0);
    expectNoPageErrors(errors);
  });
});
