import type { Page } from "@playwright/test";
import type { Mailbox } from "../../../../tests/kit";
import {
  claimTotp,
  declinedConsent,
  expect,
  processEnv,
  test,
} from "../../../../tests/kit";
import { ACCOUNT_HOME, ACCOUNT_STUB } from "./account-stub";
import { authJourney } from "./env";
import { requireJourneyApi } from "./journey-guard";

// ADR-0081 step 5: a new person signs up with the emailed code, turns on
// two-step verification in the account app, then signs in again with an emailed
// code and an authenticator code. Email is asserted at the mail catcher (the
// code comes from the message, never from the page), and the second step is the
// real one: the server refuses the sign-in until the authenticator code is in.
//
// The account app runs for real on the account port (playwright.config.ts) and
// reaches the person through auth's single sign-on hand-off, so the session the
// sign-up made is the one the security page uses.

const { accountOrigin: ACCOUNT_APP, authOrigin: AUTH_ORIGIN } = authJourney;

const CONTINUE = /^continue$/iu;
const SET_UP = /^set up$/iu;
const TURN_ON = /^turn on$/iu;
const SAVED_CODES = /^i've saved my codes$/iu;
const CANT_SCAN = /can't scan it/iu;
const SECRET_KEY = /^[A-Z2-7]{16,}$/u;
const ENABLED_BADGE = /^on$/iu;
const RESEND = /^send a new code$/iu;
const NEW_CODE_SENT = /we sent a new email/iu;
// The first visit to the account app signs in through auth; a dev server compiles each page then.
const ACCOUNT_FIRST_LOAD_MS = 60_000;
const COOLDOWN_WAIT_MS = 75_000;
const CODE_SUBJECT = /is your Barrels code/iu;
const SETUP_TITLE = /set up your authenticator/iu;
const TWO_STEP_ON = /two-step verification is on/iu;

test.use({
  storageState: {
    cookies: [],
    origins: [declinedConsent(AUTH_ORIGIN), declinedConsent(ACCOUNT_APP)],
  },
});

/**
 * Asks for an emailed code and returns it from the mail catcher. The API sends
 * one code per mailbox per 60 seconds and ignores a request inside that time, so
 * a second request ("again") waits for the page's own "Send a new code" button,
 * which opens when the cooldown is over, and uses that.
 */
async function requestCode(
  page: Page,
  mailbox: Mailbox,
  email: string,
  again = false
): Promise<string> {
  await requireJourneyApi();
  const requestedAt = Date.now();
  await page.goto("/");
  await page.getByLabel("Email address").fill(email);
  await requireJourneyApi();
  await page.getByRole("button", { name: CONTINUE }).click();
  await expect(page.getByLabel("Email code")).toBeVisible();
  if (again) {
    const resend = page.getByRole("button", { name: RESEND });
    await expect(resend).toBeEnabled({ timeout: COOLDOWN_WAIT_MS });
    await requireJourneyApi();
    await resend.click();
    await expect(page.getByText(NEW_CODE_SENT)).toBeVisible();
  }
  return mailbox.waitForCode({
    to: email,
    since: requestedAt - 1000,
    subject: CODE_SUBJECT,
  });
}

test("a new person signs up by email code, turns on two-step and signs in with both", {
  tag: "@journey-sign-up-two-step",
}, async ({ page, context, data, mailbox, request }) => {
  expect(
    processEnv.ACCOUNT_SSO_CLIENT_SECRET,
    "export ACCOUNT_SSO_CLIENT_SECRET (the same value for the API and this run)"
  ).toBeTruthy();
  // The 60-second emailed-code cooldown makes the second sign-in slow, so this
  // journey is not tagged @smoke: it runs in the full set only.
  test.setTimeout(240_000);
  // Compile the Account routes before the browser needs a short-lived handoff.
  // This request fixture has its own cookies.
  for (const path of ["/security", "/auth/callback"]) {
    await request.get(`${ACCOUNT_APP}${path}`, {
      maxRedirects: 0,
      timeout: ACCOUNT_FIRST_LOAD_MS,
    });
  }
  // The account app lives on another host in production; here its home is a
  // stub so the sign-in redirect can be asserted without loading it.
  await page.route(`${ACCOUNT_STUB}**`, (route) =>
    route.fulfill({ contentType: "text/html", body: "<h1>Account home</h1>" })
  );
  const email = data.email("sign-up");

  // 1. Sign up: the emailed code creates the account and signs the person in.
  const signUpCode = await requestCode(page, mailbox, email);
  await requireJourneyApi();
  await page.getByLabel("Email code").fill(signUpCode);
  await expect(page).toHaveURL(ACCOUNT_HOME);

  // 2. Turn on two-step verification in the account app.
  await page.goto(`${ACCOUNT_APP}/security`);
  await expect(
    page.getByRole("heading", { level: 1, name: "Security" })
  ).toBeVisible({ timeout: ACCOUNT_FIRST_LOAD_MS });
  await page.getByRole("button", { name: SET_UP }).click();
  await expect(page.getByText(SETUP_TITLE)).toBeVisible();
  await page.getByText(CANT_SCAN).click();
  const secret = (await page.getByText(SECRET_KEY).textContent())?.trim() ?? "";
  expect(secret).not.toBe("");
  const setupCode = await claimTotp(secret, {
    onWait: (ms) => test.info().setTimeout(test.info().timeout + ms),
  });
  await requireJourneyApi();
  await page.getByLabel("6-digit code").fill(setupCode);
  await page.getByRole("button", { name: TURN_ON }).click();
  await expect(page.getByText(TWO_STEP_ON)).toBeVisible();
  await page.getByRole("button", { name: SAVED_CODES }).click();
  await expect(page.getByText(ENABLED_BADGE)).toBeVisible();

  // 3. Sign in again from a clean browser: the emailed code alone is not enough.
  await context.clearCookies();
  const signInCode = await requestCode(page, mailbox, email, true);
  await requireJourneyApi();
  await page.getByLabel("Email code").fill(signInCode);
  const authenticator = page.getByLabel("Authenticator code");
  await expect(authenticator).toBeVisible();
  await expect(page).not.toHaveURL(ACCOUNT_HOME);
  const stepCode = await claimTotp(secret, {
    onWait: (ms) => test.info().setTimeout(test.info().timeout + ms),
  });
  await requireJourneyApi();
  await authenticator.fill(stepCode);
  await expect(page).toHaveURL(ACCOUNT_HOME);
});
