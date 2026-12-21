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
 * Read-only journey (#3748, child of #2902): the staging test account signs in
 * by password at auth, lands signed in, signs out, and a protected page then
 * sends it back to sign-in. Email-code sign-in stays on the journeys stack
 * (Mailpit, #3066): staging has no mailbox the test can read. Skipped, with a
 * reason, until STAGING_E2E_EMAIL and STAGING_E2E_PASSWORD are set.
 *
 * The sign-out steps end this browser's sessions only (the account app's own
 * POST /auth/logout, then "Sign out of Barrels on this phone",
 * apps/web/auth/src/app/signed-out/page.tsx), not
 * "Sign out of all apps": that revokes every session of the account and would
 * sign out the other journeys using the same test account while they run.
 */

const ERROR_BOUNDARY = /something went wrong/iu;
const PERSONAL_INFO = /^personal info$/iu;
const ACCOUNT_MENU = /your account menu$/iu;
const SIGN_OUT_ITEM = /^sign out$/iu;
const SIGNED_OUT_OF_APP = /^you signed out of /iu;
const SIGN_OUT_THIS_DEVICE = /^sign out of barrels on this phone$/iu;
const SIGNED_OUT_THIS_PHONE = /^you.re signed out of barrels on this phone$/iu;
const SIGN_IN_HEADING = /^sign in/iu;

test.describe("Auth, sign-in and sign-out", {
  tag: "@journey-auth-sign-out",
}, () => {
  test("the test account signs in by password, signs out, and a protected page asks for sign-in again", async ({
    page,
    account,
    requireAccount,
    stagingDomain,
  }) => {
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
    const onAuth = () => onApp(page, "auth");
    const onAccount = () => onApp(page, "account");

    // 1. A protected page hands the visitor to auth; the password signs in.
    await page.goto(host(stagingDomain, "account", "/profile"));
    await expect.poll(onAuth).toBe(true);
    await signInWithPassword(page, account);
    await expect.poll(onAccount, { timeout: 30_000 }).toBe(true);
    await expect(
      page.getByRole("heading", { level: 1, name: PERSONAL_INFO })
    ).toBeVisible();
    await expect(page.getByText(ERROR_BOUNDARY)).toHaveCount(0);

    // 2. The account menu offers one Sign out. It is only checked, never
    // clicked: it posts to /auth/logout-all, which revokes every session of the
    // account and would sign out the other journeys sharing the test account.
    await page.getByRole("button", { name: ACCOUNT_MENU }).click();
    await expect(
      page.getByRole("menuitem", { name: SIGN_OUT_ITEM })
    ).toBeVisible();

    // 3. A phone app's sign-out ends the app's own session (POST /auth/logout
    // revokes this app's session only, not logout-all), then lands on auth,
    // which says so and offers to end this browser's auth session. The account
    // app keeps its own session cookie, so ending only the auth one would leave
    // /profile open.
    // The route refuses a POST without its own Origin (logout CSRF, #4365).
    // Sent from the page, not page.request: the browser's own request goes
    // through the staging Access route and carries the token, and the browser
    // adds the Origin header itself.
    await page.evaluate(
      async (url) => {
        await fetch(url, { method: "POST", credentials: "include" });
      },
      host(stagingDomain, "account", "/auth/logout")
    );
    await page.goto(
      host(stagingDomain, "auth", "/signed-out?app=account&device=1")
    );
    await expect(
      page.getByRole("heading", { name: SIGNED_OUT_OF_APP })
    ).toBeVisible();
    await page.getByRole("button", { name: SIGN_OUT_THIS_DEVICE }).click();
    await expect(
      page.getByRole("heading", { name: SIGNED_OUT_THIS_PHONE })
    ).toBeVisible();

    // 4. The protected page no longer opens: it goes back to sign-in.
    await page.goto(host(stagingDomain, "account", "/profile"));
    await expect.poll(onAuth, { timeout: 30_000 }).toBe(true);
    await expect(
      page.getByRole("heading", { name: SIGN_IN_HEADING })
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { level: 1, name: PERSONAL_INFO })
    ).toHaveCount(0);
    expectNoPageErrors(errors);
  });
});
