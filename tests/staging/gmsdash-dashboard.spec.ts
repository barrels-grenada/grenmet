import {
  DASHBOARD_HEADING,
  ERROR_BOUNDARY,
  PRO_HEADING,
  PRO_ORGANISATIONS,
  PRO_WARNINGS_EMPTY,
  PRO_WARNINGS_FAILED,
  RAW_GUIDANCE_NOTE,
  WARNINGS_HEADING,
  WARNINGS_UNAVAILABLE,
} from "./app-words";
import { expectNoPageErrors } from "./signed-in-safe";
import {
  expect,
  host,
  signInThroughApp,
  test,
  watchPageErrors,
} from "./staging";

/**
 * Read-only journey (#2902) with the basic account. Its organisation can have GMS
 * Pro or not: anyone who manages access on staging can switch it. Each has its own
 * home page, so the journey checks the one it gets.
 */

test.describe("GMS Pro home", {
  // @staging-only: gmsdash (3013) is a Cloudflare Worker behind Access on staging, not in the journeys stack.
  tag: ["@journey-gmsdash-dashboard", "@staging-only"],
}, () => {
  test("a signed-in member gets the home page of their organisation", async ({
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
      "STAGING_E2E_EMAIL and STAGING_E2E_PASSWORD are not set (#4343, review by 2027-01-31)"
    );
    if (!account) return;
    const errors = watchPageErrors(page);

    await signInThroughApp(page, account, stagingDomain, "gmspro", "/signin");

    const response = await page.goto(host(stagingDomain, "gmspro", "/"));
    expect(response?.status()).toBeLessThan(400);
    const pro = page.getByRole("heading", { level: 1, name: PRO_HEADING });
    const basic = page.getByRole("heading", {
      level: 1,
      name: DASHBOARD_HEADING,
    });
    await expect(pro.or(basic)).toBeVisible();
    if (await pro.isVisible()) {
      await expect(
        page.getByRole("heading", { level: 2, name: PRO_ORGANISATIONS })
      ).toBeVisible();
      await expect(page.getByText(PRO_WARNINGS_FAILED)).toHaveCount(0);
      const warnings = page.getByRole("region", { name: WARNINGS_HEADING });
      await expect(
        warnings
          .getByText(PRO_WARNINGS_EMPTY)
          .or(warnings.getByRole("region"))
          .first()
      ).toBeVisible();
    } else {
      await expect(
        page.getByRole("note").filter({ hasText: RAW_GUIDANCE_NOTE })
      ).toHaveCount(0);
      await expect(
        page.getByRole("heading", { level: 2, name: WARNINGS_HEADING })
      ).toBeVisible();
      await expect(page.getByText(WARNINGS_UNAVAILABLE)).toHaveCount(0);
    }
    await expect(page.getByText(ERROR_BOUNDARY)).toHaveCount(0);
    expectNoPageErrors(errors);
  });
});
