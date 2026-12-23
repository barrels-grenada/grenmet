import {
  ACCOUNT_MENU,
  ERROR_BOUNDARY,
  PERSONAL_INFO,
  SIGN_IN_PREFIX,
  SIGN_OUT_ITEM,
  SIGN_OUT_THIS_DEVICE,
  SIGNED_OUT_OF_APP,
  SIGNED_OUT_THIS_PHONE,
} from "./app-words";
import { expectNoPageErrors } from "./signed-in-safe";
import {
  expect,
  host,
  LOCAL_DOMAIN,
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
    // The route answers 303 to the auth app, another origin: followed by the
    // page's fetch it would be refused as cross-origin ("Failed to fetch"), so the
    // redirect is not followed. A browser that sees the 303 gives an opaque
    // redirect (the local stack; it still stores the cookie the 303 clears). On
    // staging the Access route (access-headers.ts) follows the redirect in Node and
    // answers the page with the final page, a plain 200. Both mean the route
    // answered; a refused or failed request throws and fails the journey. The
    // opaque redirect is accepted on the local stack only: on staging a sign-out
    // that redirects out of staging must still fail.
    const accountUrl = host(stagingDomain, "account", "/");
    const cookieKey = (cookie: {
      domain: string;
      name: string;
      path: string;
    }) => `${cookie.name}|${cookie.domain}|${cookie.path}`;
    const before = await page.context().cookies(accountUrl);
    const answer = await page.evaluate(
      async (url) => {
        const response = await fetch(url, {
          method: "POST",
          credentials: "include",
          redirect: "manual",
        });
        return { type: response.type, status: response.status };
      },
      host(stagingDomain, "account", "/auth/logout")
    );
    const isLocal = stagingDomain === LOCAL_DOMAIN;
    expect(
      (isLocal && answer.type === "opaqueredirect") ||
        (answer.status >= 200 && answer.status < 300),
      "the sign-out route answered neither a redirect nor a page"
    ).toBe(true);
    // What this one call took away from the browser: the account app's session
    // cookie on the local stack (the 303 clears it). On staging the Access route
    // answers with the final page; whether the browser loses the cookie there too
    // has not been confirmed, and step 5 holds either way. The name is not
    // assumed: it is whatever this call cleared.
    const after = new Set(
      (await page.context().cookies(accountUrl)).map(cookieKey)
    );
    const cleared = before.filter((cookie) => !after.has(cookieKey(cookie)));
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

    // 4. The protected page no longer opens: it goes back to sign-in. This shows
    // that this browser is signed out of the app.
    await page.goto(host(stagingDomain, "account", "/profile"));
    await expect.poll(onAuth, { timeout: 30_000 }).toBe(true);
    await expect(
      page.getByRole("heading", { name: SIGN_IN_PREFIX })
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { level: 1, name: PERSONAL_INFO })
    ).toHaveCount(0);

    // 5. The server ended the session, not only the browser. The route clears the
    // cookie even when its call to the API fails
    // (apps/web/account/src/app/auth/logout/route.ts), so step 4 alone does not
    // show that. The cookie the call cleared is put back now, after the auth
    // session ended in step 3 (with it alive, a silent sign-in could open the page
    // again); a session the server still held would open /profile. If nothing was
    // cleared there is nothing to put back, and step 4 already sent the cookie.
    if (cleared.length > 0) {
      await page.context().addCookies(cleared);
    }
    await page.goto(host(stagingDomain, "account", "/profile"));
    await expect.poll(onAuth, { timeout: 30_000 }).toBe(true);
    await expect(
      page.getByRole("heading", { name: SIGN_IN_PREFIX })
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { level: 1, name: PERSONAL_INFO })
    ).toHaveCount(0);
    expectNoPageErrors(errors);
  });
});
