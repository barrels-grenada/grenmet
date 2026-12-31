import { BOARD_HEADING } from "./app-words";
import { appUrl, expect, host, test } from "./staging";

const AUTH_HOST_URL = appUrl("auth");

/**
 * Read-only journey (#2902): the permission-denial path of the CAP warning
 * desk. A signed-out visitor never sees the board; the desk sends them to the
 * Barrels sign-in instead. No account is needed, so this journey always runs.
 */

test.describe("CAP desk, signed out", {
  tag: "@journey-cap-desk-signed-out",
}, () => {
  test("a signed-out visitor is sent to sign-in and sees no board", async ({
    page,
    stagingDomain,
  }) => {
    await page.goto(host(stagingDomain, "cap", "/desk"));
    await expect(page).toHaveURL(AUTH_HOST_URL);
    await expect(
      page.getByRole("heading", { level: 1, name: BOARD_HEADING })
    ).toHaveCount(0);
  });
});
