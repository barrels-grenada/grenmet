import {
  ADMIN_ERROR_BOUNDARY,
  openAdminConsole,
  requireAdminTestAccount,
} from "./admin";
import { expectNoPageErrors } from "./signed-in-safe";
import { expect, test, watchPageErrors } from "./staging";

const AUDIT_HEADING = /^audit log$/iu;

/**
 * Read-only journey (#2902): an admin opens the audit log of the admin
 * console and sees the page with no error. Skipped, with a reason, until
 * STAGING_ADMIN_EMAIL and STAGING_ADMIN_PASSWORD are set.
 */
test.describe("Admin console, audit", {
  // @staging-only: the admin console (3012) is not in the journeys stack and sits behind Access on staging.
  tag: ["@journey-admin-audit", "@staging-only"],
}, () => {
  test("an admin opens the audit log", async ({
    page,
    adminAccount,
    requireAdminAccount,
    stagingDomain,
  }) => {
    if (!requireAdminTestAccount(adminAccount, requireAdminAccount)) return;
    const errors = watchPageErrors(page);
    await openAdminConsole(page, adminAccount, stagingDomain, "/audit");
    await expect(
      page.getByRole("heading", { level: 1, name: AUDIT_HEADING })
    ).toBeVisible();
    await expect(page.getByRole("main")).toBeVisible();
    await expect(page.getByText(ADMIN_ERROR_BOUNDARY)).toHaveCount(0);
    expectNoPageErrors(errors);
  });
});
