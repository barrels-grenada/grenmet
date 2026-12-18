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
 * Read-only journey (#2902): the superuser page is closed to a signed-out
 * visitor. The visit is redirected to the console's /signin and then to the
 * Barrels sign-in (apps/web/admin/src/proxy.ts), so no admin page or invitation
 * control is rendered. No account is needed, so this journey always runs.
 */

const INVITE = /invite/iu;
const SUPERUSERS = /superusers/iu;
const AUTH_HOST_URL = appUrl("auth");

test.describe("Admin console, superusers denied", {
  // @staging-only: the admin console (3012) is not in the journeys stack and sits behind Access on staging.
  tag: ["@journey-admin-superusers-denied", "@staging-only"],
}, () => {
  test("a signed-out visitor cannot see the superuser page", async ({
    page,
    stagingDomain,
  }) => {
    const errors = watchPageErrors(page);
    const response = await page.goto(
      host(stagingDomain, "admin", "/superusers")
    );
    const chain = redirectChain(response);
    expect(
      chain.some((url) => {
        const parsed = new URL(url);
        return isOnApp(parsed, "admin") && parsed.pathname === "/signin";
      })
    ).toBe(true);
    await expect(page).toHaveURL(AUTH_HOST_URL);
    await expect(
      page.getByRole("heading", { level: 1, name: SUPERUSERS })
    ).toHaveCount(0);
    await expect(page.getByRole("button", { name: INVITE })).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});
