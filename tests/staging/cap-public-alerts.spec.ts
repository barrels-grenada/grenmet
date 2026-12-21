import { expectNoPageErrors } from "./signed-in-safe";
import { expect, host, test, watchPageErrors } from "./staging";

/**
 * Read-only journey (#2902): the public alert hub of the CAP service. A visitor
 * with no account reads the home page: it loads, has its title and main
 * landmark, and throws no page error. Nothing is submitted.
 */

const HUB_TITLE = /grenada weather alerts/iu;

test.describe("CAP public alert hub", {
  tag: "@journey-cap-public-alerts",
}, () => {
  test("the public alert hub loads for a visitor with no account", async ({
    page,
    stagingDomain,
  }) => {
    const errors = watchPageErrors(page);
    const response = await page.goto(host(stagingDomain, "cap", "/"));
    expect(response?.status()).toBe(200);
    expect(
      HUB_TITLE.test(await page.title()),
      "the hub has not got its title"
    ).toBe(true);
    await expect(page.getByRole("main")).toBeVisible();
    expectNoPageErrors(errors);
  });
});
