import { expectNoPageErrors } from "./signed-in-safe";
import { expect, host, test, watchPageErrors } from "./staging";

/**
 * Read-only journey (#2902): the public alert history of the CAP service. A
 * visitor with no account reads the history page: it loads with its main
 * landmark and throws no page error. Nothing is submitted.
 */

test.describe("CAP public history", {
  tag: "@journey-cap-public-history",
}, () => {
  test("the public alert history loads for a visitor with no account", async ({
    page,
    stagingDomain,
  }) => {
    const errors = watchPageErrors(page);
    const response = await page.goto(host(stagingDomain, "cap", "/history"));
    expect(response?.status()).toBe(200);
    await expect(page.getByRole("main")).toBeVisible();
    expectNoPageErrors(errors);
  });
});
