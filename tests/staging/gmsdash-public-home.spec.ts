import { GMSDASH_ACCESS_USE } from "./access-headers";
import { expect, host, test, watchPageErrors } from "./staging";

// gmsdash.staging sits behind Cloudflare Access (#3638): send the service token
// to that host only, and record no trace, screenshot or video (access-headers.ts).
test.use(GMSDASH_ACCESS_USE);

/**
 * Read-only journey (#2902): the GMS Dashboard home page for a visitor with no
 * account. It shows the dashboard heading and the access explanation, and throws
 * no page error. Nothing is submitted.
 */

const DASHBOARD_HEADING = /^gms dashboard$/iu;
const ACCESS_EXPLAINED = /^how access works$/iu;

test.describe("GMS Dashboard, home", {
  tag: "@journey-gmsdash-public-home",
}, () => {
  test("a visitor with no account sees the dashboard and how access works", async ({
    page,
    stagingDomain,
  }) => {
    const errors = watchPageErrors(page);
    const response = await page.goto(host(stagingDomain, "gmsdash", "/"));
    expect(response?.status()).toBe(200);
    await expect(
      page.getByRole("heading", { level: 1, name: DASHBOARD_HEADING })
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { level: 2, name: ACCESS_EXPLAINED })
    ).toBeVisible();
    expect(errors).toEqual([]);
  });
});
