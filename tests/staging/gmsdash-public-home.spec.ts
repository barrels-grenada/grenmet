import { expectNoPageErrors } from "./signed-in-safe";
import { expect, host, test, watchPageErrors } from "./staging";

/**
 * Read-only journey (#2902): GMS Pro home page for a visitor with no
 * account. It shows the dashboard heading and the access explanation, and throws
 * no page error. Nothing is submitted.
 */

const DASHBOARD_HEADING = /^gms pro$/iu;
const ACCESS_EXPLAINED = /^how access works$/iu;

test.describe("GMS Pro, home", {
  // @staging-only: gmsdash (3013) is a Cloudflare Worker behind Access on staging, not in the journeys stack.
  tag: ["@journey-gmsdash-public-home", "@staging-only"],
}, () => {
  test("a visitor with no account sees the dashboard and how access works", async ({
    page,
    stagingDomain,
  }) => {
    const errors = watchPageErrors(page);
    const response = await page.goto(host(stagingDomain, "gmspro", "/"));
    expect(response?.status()).toBe(200);
    await expect(
      page.getByRole("heading", { level: 1, name: DASHBOARD_HEADING })
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { level: 2, name: ACCESS_EXPLAINED })
    ).toBeVisible();
    expectNoPageErrors(errors);
  });
});
