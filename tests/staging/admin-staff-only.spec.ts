import { OVERVIEW } from "./app-words";
import {
  appUrl,
  expect,
  host,
  isOnApp,
  test,
  watchNavigations,
  watchPageErrors,
} from "./staging";

/**
 * Read-only journey (#2902): the admin console's sign-in gate. A signed-out
 * visitor is redirected from the console to its own /signin page, which hands
 * off to the Barrels sign-in (apps/web/admin/src/proxy.ts). The "Barrels staff
 * only" notice is for a signed-in session that is not admitted, so it does not
 * show here. No account is needed, so this journey always runs.
 */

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
    const navigations = watchNavigations(page);
    await page.goto(host(stagingDomain, "admin", "/"));
    await expect(page).toHaveURL(AUTH_HOST_URL);
    expect(
      navigations.some((url) => {
        const parsed = new URL(url);
        return isOnApp(parsed, "admin") && parsed.pathname === "/signin";
      })
    ).toBe(true);
    await expect(
      page.getByRole("heading", { level: 1, name: OVERVIEW })
    ).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});
