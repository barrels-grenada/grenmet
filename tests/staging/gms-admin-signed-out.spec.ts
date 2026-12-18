import {
  appUrl,
  brokenImages,
  expect,
  host,
  test,
  watchPageErrors,
} from "./staging";

const AUTH_HOST_URL = appUrl("auth");
// The heading names GMS Admin, but falls back to the plain form when the app
// label lookup is slow (apps/web/auth/src/app/page.tsx, codeFirstHeading).
const SIGN_IN_HEADING = /^sign in or create an account/iu;

/**
 * Read-only journey: GMS Admin (apps/web/gaa-admin, served at gms.barrels.gd)
 * for a signed-out visitor. The entry page and every protected page hand the
 * visitor to the Barrels sign-in, which names GMS Admin when it can, and nothing of the
 * console renders first. No account is needed, so this journey always runs.
 */
const PROTECTED_PATHS = ["/users", "/roles", "/hr", "/hr-setup", "/roster"];

test.describe("GMS Admin, signed out", {
  tag: "@journey-gms-admin-signed-out",
}, () => {
  test("the entry page hands a signed-out visitor to a GMS Admin sign-in with no errors", async ({
    page,
    stagingDomain,
  }) => {
    const errors = watchPageErrors(page);
    await page.goto(host(stagingDomain, "gms"));
    await expect(page).toHaveURL(AUTH_HOST_URL);
    await expect(
      page.getByRole("heading", { level: 1, name: SIGN_IN_HEADING })
    ).toBeVisible();
    expect(new URL(page.url()).searchParams.get("app")).toBe("gaa-admin");
    await page.waitForLoadState("networkidle");
    expect(await brokenImages(page)).toEqual([]);
    expect(errors).toEqual([]);
  });

  for (const path of PROTECTED_PATHS) {
    test(`${path} sends a signed-out visitor to sign-in and shows no console`, async ({
      page,
      stagingDomain,
    }) => {
      const errors = watchPageErrors(page);
      await page.goto(host(stagingDomain, "gms", path));
      await expect(page).toHaveURL(AUTH_HOST_URL);
      await expect(
        page.getByRole("heading", { level: 1, name: SIGN_IN_HEADING })
      ).toBeVisible();
      expect(new URL(page.url()).searchParams.get("app")).toBe("gaa-admin");
      expect(errors).toEqual([]);
    });
  }
});
