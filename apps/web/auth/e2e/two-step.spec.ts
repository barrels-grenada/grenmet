import { expect, test } from "@playwright/test";
import { accountPool, claimTotp, processEnv } from "../../../../tests/kit";
import { agreeIfAsked } from "./agree";
import { requireJourneyApi } from "./journey-guard";

// The one real two-step sign-in through the page: password, then a code from
// the authenticator secret. It never bypasses the second step. It needs an
// account with two-step verification on, given a secret in E2E_ACCOUNTS (one
// entry with `totpSecret`) or STAGING_E2E_TOTP_SECRET; without one it skips.

const PASSWORD_SIGN_IN = "/?method=password";
const ACCOUNT_HOME = "http://account.e2e.test/";
const AUTHENTICATOR_CODE = /^authenticator code$/iu;
const VERIFY_AND_SIGN_IN = /^verify and sign in$/iu;

const twoStepAccount = accountPool(processEnv).find(
  (account) => account.totpSecret
);

test("a two-step account signs in with its password and an authenticator code", {
  tag: "@journey-two-step-sign-in",
}, async ({ page }) => {
  test.skip(
    !twoStepAccount?.totpSecret,
    "no account in the pool has a TOTP secret; the staging release gate covers the code step through STAGING_E2E_TOTP_SECRET (#4344, docs/testing.md)"
  );
  if (!twoStepAccount?.totpSecret) return;
  await requireJourneyApi();
  await page.route("http://account.e2e.test/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<h1>Account home</h1>",
    })
  );
  await page.goto(PASSWORD_SIGN_IN);
  await page.getByLabel("Email address").fill(twoStepAccount.email);
  await page
    .getByRole("textbox", { name: "Password" })
    .fill(twoStepAccount.password);
  await requireJourneyApi();
  await page.getByRole("button", { name: "Sign in" }).click();

  const code = await claimTotp(twoStepAccount.totpSecret, {
    // Each wait for an unused step is added to the test's time limit.
    onWait: (ms) => test.info().setTimeout(test.info().timeout + ms),
  });
  // The claim can wait minutes, so the stack is checked again.
  await requireJourneyApi();
  await page.getByLabel(AUTHENTICATOR_CODE).fill(code);
  await page.getByRole("button", { name: VERIFY_AND_SIGN_IN }).click();

  await agreeIfAsked(page, ACCOUNT_HOME);
  await expect(page).toHaveURL(ACCOUNT_HOME);
});
