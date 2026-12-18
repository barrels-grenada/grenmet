import {
  appUrl,
  expect,
  host,
  isOnApp,
  redirectChain,
  test,
  watchPageErrors,
} from "./staging";

/**
 * Read-only journey (#2902): the admin console's sign-in gate. A signed-out
 * visitor is redirected from the console to its own /signin page, which hands
 * off to the Barrels sign-in (apps/web/admin/src/proxy.ts). The "Barrels staff
 * only" notice is for a signed-in session that is not admitted, so it does not
 * show here. No account is needed, so this journey always runs.
 */

const OVERVIEW = /^overview$/iu;
const AUTH_HOST_URL = appUrl("auth");

test.describe("Admin console, signed out", {
  // @staging-only: the admin console (3012) is not in the journeys stack and sits behind Access on staging.
  tag: ["@journey-admin-staff-only", "@staging-only"],
}, () => {
  test("a signed-out visitor is sent to sign-in, not shown the overview", async ({
    page,
    stagingDomain,
  }) => {
    const errors = watchPageErrors(page);
    const response = await page.goto(host(stagingDomain, "admin", "/"));
    const chain = redirectChain(response);
    expect(
      chain.some((url) => {
        const parsed = new URL(url);
        return isOnApp(parsed, "admin") && parsed.pathname === "/signin";
      })
    ).toBe(true);
    await expect(page).toHaveURL(AUTH_HOST_URL);
    await expect(
      page.getByRole("heading", { level: 1, name: OVERVIEW })
    ).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});
