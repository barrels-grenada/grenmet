import type { Page } from "@playwright/test";
import type { Mailbox } from "../../../../tests/kit";
import {
  addVirtualAuthenticator,
  declinedConsent,
  expect,
  test,
} from "../../../../tests/kit";
import { ACCOUNT_HOME, ACCOUNT_STUB } from "./account-stub";
import { authJourney } from "./env";
import { requireJourneyApi } from "./journey-guard";

// ADR-0082 and #3096: passkeys work through the real sites. Chromium's virtual
// authenticator stands in for Face ID or a fingerprint, so the browser runs the
// real WebAuthn ceremony and nothing secret is committed. Email is asserted at
// the mail catcher. The API flags `passkeys` and `passkeys-pilot` are seeded for
// the local stack by scripts/seed_e2e_passkeys.py (e2e-api.sh prepare).
//
// The account app runs for real beside auth (playwright.config.ts); the
// relying party is `localhost`. The 60-second emailed-code cooldown makes the
// first journey slow, so it is not tagged @smoke.

const { accountOrigin: ACCOUNT_APP, authOrigin: AUTH_ORIGIN } = authJourney;
const PASSKEY_PROMPT = `${AUTH_ORIGIN}/passkeys/new`;

const CONTINUE = /^continue$/iu;
const RESEND = /^send a new code$/iu;
const NEW_CODE_SENT = /we sent a new email/iu;
const CODE_SUBJECT = /is your Barrels code/iu;
const USE_DEVICE = /^use face id or fingerprint$/iu;
const NOT_NOW = /^not now$/iu;
const SAVED_CODES = /^i have saved them$/iu;
const SIGN_IN_WITH_PASSKEY = /^sign in with a passkey$/iu;
const WAITING_FOR_PASSKEY = /^waiting for your passkey/iu;
const RENAME = /^rename passkey/iu;
const REMOVE = /^remove passkey/iu;
const SAVE_NAME = /^save name$/iu;
const YES_REMOVE = /^yes, remove it$/iu;
const RENAMED = /renamed to "e2e laptop"/iu;
const REMOVED = /passkey removed/iu;
const NO_PASSKEY = /sign in faster with face id or fingerprint/iu;
// The first visit to the account app signs in through auth; a dev server compiles each page then.
const ACCOUNT_FIRST_LOAD_MS = 60_000;
const COOLDOWN_WAIT_MS = 75_000;
const PASSKEY_NAME = "E2E laptop";

test.use({
  storageState: {
    cookies: [],
    origins: [declinedConsent(AUTH_ORIGIN), declinedConsent(ACCOUNT_APP)],
  },
});

/** Asks for an emailed code and returns it; `again` waits out the 60-second cooldown first. */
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

/** Signs in with the emailed code; an eligible account lands on the passkey offer. */
async function signInWithCode(
  page: Page,
  mailbox: Mailbox,
  email: string,
  again = false
) {
  const code = await requestCode(page, mailbox, email, again);
  await requireJourneyApi();
  await page.getByLabel("Email code").fill(code);
}

async function stubAccountHome(page: Page) {
  // The account app lives on another host in production; here its home is a
  // stub so the sign-in redirect can be asserted without loading it.
  await page.route(`${ACCOUNT_STUB}**`, (route) =>
    route.fulfill({ contentType: "text/html", body: "<h1>Account home</h1>" })
  );
}

test("a person adds a passkey, signs in with it, renames it, removes it and still signs in by email", {
  tag: "@journey-passkeys",
}, async ({ page, context, data, mailbox }) => {
  test.setTimeout(300_000);
  await stubAccountHome(page);
  const authenticator = await addVirtualAuthenticator(page);
  try {
    const email = data.email("passkey");

    // 1. Sign in with an emailed code and accept the one-time upgrade prompt.
    await signInWithCode(page, mailbox, email);
    await expect(page).toHaveURL(PASSKEY_PROMPT);
    await page.getByRole("button", { name: USE_DEVICE }).click();
    // The recovery codes screen shows only when the API made codes.
    const saved = page.getByRole("button", { name: SAVED_CODES });
    await expect
      .poll(
        async () => ACCOUNT_HOME.test(page.url()) || (await saved.isVisible())
      )
      .toBe(true);
    if (await saved.isVisible()) await saved.click();
    await expect(page).toHaveURL(ACCOUNT_HOME);
    expect(await authenticator.credentials()).toHaveLength(1);

    // 2. Sign out and sign in again with the passkey: first from the email box,
    // where the device answers the autofill offer as the page loads.
    await context.clearCookies();
    await requireJourneyApi();
    await page.goto("/");
    await expect(page).toHaveURL(ACCOUNT_HOME);

    // Then with the button. The device waits until it is pressed: answering the
    // autofill offer signs in first, and the button then asks who is signing in.
    await context.clearCookies();
    await authenticator.answers(false);
    await page.goto("/");
    await page.getByText("More ways to sign in").click();
    await page.getByRole("button", { name: SIGN_IN_WITH_PASSKEY }).click();
    await expect(
      page.getByRole("button", { name: WAITING_FOR_PASSKEY })
    ).toBeVisible();
    await requireJourneyApi();
    await authenticator.answers(true);
    await expect(page).toHaveURL(ACCOUNT_HOME);

    // 3. Security in the account app: rename the passkey.
    await page.goto(`${ACCOUNT_APP}/security`);
    await expect(
      page.getByRole("heading", { level: 1, name: "Security" })
    ).toBeVisible({ timeout: ACCOUNT_FIRST_LOAD_MS });
    await page.getByRole("button", { name: RENAME }).click();
    await page.getByLabel("Passkey name").fill(PASSKEY_NAME);
    await page.getByRole("button", { name: SAVE_NAME }).click();
    await expect(page.getByText(RENAMED)).toBeVisible();

    // 4. Remove it. The session is a fresh passkey sign-in, so the API allows it.
    await page.getByRole("button", { name: REMOVE }).click();
    await page.getByRole("button", { name: YES_REMOVE }).click();
    await expect(page.getByText(REMOVED)).toBeVisible();

    // 5. The emailed code still signs in.
    await context.clearCookies();
    await signInWithCode(page, mailbox, email, true);
    // Signed in again by the code alone. The offer marker is a cookie that
    // clearCookies removed and the account has no passkey now, so the upgrade
    // prompt shows again; "Not now" goes on to the account home.
    await expect(page).toHaveURL(PASSKEY_PROMPT);
    await page.getByRole("button", { name: NOT_NOW }).click();
    await expect(page).toHaveURL(ACCOUNT_HOME);
  } finally {
    await authenticator.remove();
  }
});

test("a device that cannot verify the person adds no passkey", {
  tag: "@journey-passkeys-unverified",
}, async ({ page, data, mailbox }) => {
  test.setTimeout(180_000);
  await stubAccountHome(page);
  const authenticator = await addVirtualAuthenticator(page, {
    userVerified: false,
  });
  try {
    const email = data.email("passkey-unverified");
    await signInWithCode(page, mailbox, email);
    await expect(page).toHaveURL(PASSKEY_PROMPT);
    const add = page.getByRole("button", { name: USE_DEVICE });
    await add.click();
    // Refused: the page stays on the offer and is usable again.
    await expect(add).toBeEnabled();
    await expect(page).toHaveURL(PASSKEY_PROMPT);

    await page.goto(`${ACCOUNT_APP}/security`);
    await expect(
      page.getByRole("heading", { level: 1, name: "Security" })
    ).toBeVisible({ timeout: ACCOUNT_FIRST_LOAD_MS });
    await expect(page.getByText(NO_PASSKEY)).toBeVisible();
    await expect(page.getByRole("button", { name: RENAME })).toHaveCount(0);
  } finally {
    await authenticator.remove();
  }
});
