import { openFirstBusiness, requireTestAccount, signInToPwa } from "./pwa-app";
import { expect, test, watchPageErrors } from "./staging";

/**
 * Read-only journey (#2697, after #3327 put the Pages projects on their
 * hosts): the staging test account signs in to Salesbus through auth and opens
 * Today. Nothing is started or recorded. It needs a business with Salesbus
 * switched on and the `salesbus-member` role for that account (an owner step).
 */

const TODAY_TAB = /^today$/iu;
const NO_BUSINESS = /has no business set up for salesbus/iu;
const ERROR_BOUNDARY = /something went wrong/iu;

test.describe("Salesbus Today", {
  // @staging-only: a phone app on Cloudflare Pages (3030), not in the journeys stack.
  tag: ["@journey-salesbus-today", "@staging-only"],
}, () => {
  test("the test account signs in and opens Today", async ({
    page,
    account,
    requireAccount,
    stagingDomain,
  }) => {
    if (!requireTestAccount(account, requireAccount)) return;
    const errors = watchPageErrors(page);

    await signInToPwa(page, account, stagingDomain, "salesbus");
    const sections = page.getByRole("navigation", { name: "Sections" });
    await openFirstBusiness(page, sections, NO_BUSINESS);
    await expect(
      sections.getByRole("button", { name: TODAY_TAB })
    ).toHaveAttribute("aria-current", "page");
    await expect(page.getByText(ERROR_BOUNDARY)).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});
