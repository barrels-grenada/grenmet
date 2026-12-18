import { processEnv } from "../kit/env";
import {
  appUrl,
  expect,
  host,
  signInWithPassword,
  test,
  watchPageErrors,
} from "./staging";

const AUTH_HOST = appUrl("auth", { loose: true });
const PORTAL_HOST = appUrl("gms", { loose: true });
const ERROR_BOUNDARY = /something went wrong/iu;

/**
 * Read-only journeys as the staging test account (#933). Skipped, with a
 * reason, until STAGING_E2E_EMAIL and STAGING_E2E_PASSWORD are set.
 */

test.describe.configure({ mode: "serial" });

test("a staff member signs in and reaches the products desk and the register", async ({
  page,
  account,
  stagingDomain,
}) => {
  // The release gate sets STAGING_REQUIRE_ACCOUNT=1: a missing account is a
  // failure there, never a skip that lets an unverified tree pass (#3436).
  if (!account && processEnv.STAGING_REQUIRE_ACCOUNT === "1") {
    throw new Error(
      "STAGING_E2E_EMAIL and STAGING_E2E_PASSWORD are required in this run"
    );
  }
  test.skip(!account, "STAGING_E2E_EMAIL and STAGING_E2E_PASSWORD are not set");
  if (!account) return;
  const errors = watchPageErrors(page);
  await page.goto(host(stagingDomain, "gms"));
  await expect(page).toHaveURL(AUTH_HOST);
  // The page opens on the emailed code; the test account signs in by password.
  await signInWithPassword(page, account);
  await expect(page).toHaveURL(PORTAL_HOST, { timeout: 30_000 });

  for (const path of ["/wxproducts", "/wxproducts/hourly"]) {
    const response = await page.goto(host(stagingDomain, "gms", path));
    expect(response?.status(), path).toBeLessThan(400);
    await expect(page.getByRole("main")).toBeVisible();
    await expect(page.getByText(ERROR_BOUNDARY)).toHaveCount(0);
  }
  expect(errors).toEqual([]);
});
