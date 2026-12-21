import { expectNoPageErrors } from "./signed-in-safe";
import {
  expect,
  host,
  onApp,
  signInWithPassword,
  test,
  watchPageErrors,
} from "./staging";

/**
 * Read-only journey (#2902): the staging test account signs in at account and
 * reads its personal info and its security page. Nothing is edited. Skipped,
 * with a reason, until STAGING_E2E_EMAIL and STAGING_E2E_PASSWORD are set.
 */

const ERROR_BOUNDARY = /something went wrong/iu;
const PERSONAL_INFO = /^personal info$/iu;
const DETAILS = /^details$/iu;
// Controls that exist only once the data has loaded, never in the skeletons.
const EDIT_NAME = /^(?:edit name|add your name)$/iu;
const PASSWORD_ACTION = /^(?:change|add a password)$/iu;
const SECURITY = /^security$/iu;
const TWO_STEP = /^two-step verification$/iu;
const SIGN_IN_METHODS = /^sign-in methods$/iu;

test("the test account reads its personal info and its security page", {
  tag: "@journey-account-profile-security",
}, async ({ page, account, requireAccount, stagingDomain }) => {
  // The release gate sets STAGING_REQUIRE_ACCOUNT=1: a missing account is a
  // failure there, never a skip that lets an unverified tree pass (#3436).
  if (!account && requireAccount) {
    throw new Error(
      "STAGING_E2E_EMAIL and STAGING_E2E_PASSWORD are required in this run"
    );
  }
  test.skip(
    !account,
    "STAGING_E2E_EMAIL and STAGING_E2E_PASSWORD are not set (#4343, review by 2027-01-31)"
  );
  if (!account) return;
  const errors = watchPageErrors(page);

  await page.goto(host(stagingDomain, "account", "/profile"));
  await signInWithPassword(page, account);
  // The hostname, not the URL: a sign-in URL can carry the account host in
  // its return-to parameter.
  await expect
    .poll(() => onApp(page, "account"), { timeout: 30_000 })
    .toBe(true);
  await expect(
    page.getByRole("heading", { level: 1, name: PERSONAL_INFO })
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: DETAILS })).toBeVisible();
  await expect(page.getByRole("link", { name: EDIT_NAME })).toBeVisible();
  await expect(page.getByText(ERROR_BOUNDARY)).toHaveCount(0);

  await page.goto(host(stagingDomain, "account", "/security"));
  await expect(
    page.getByRole("heading", { level: 1, name: SECURITY })
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: TWO_STEP })).toBeVisible();
  await expect(
    page.getByRole("heading", { name: SIGN_IN_METHODS })
  ).toBeVisible();
  await expect(page.getByRole("link", { name: PASSWORD_ACTION })).toBeVisible();
  await expect(page.getByText(ERROR_BOUNDARY)).toHaveCount(0);
  expectNoPageErrors(errors);
});
