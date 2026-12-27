import { declinedConsent, expect, test } from "../../../../tests/kit";
import { authJourney } from "./env";
import { requireJourneyApi } from "./journey-guard";

// The mail catcher check (#3066): ask for a sign-in code through the page and
// read it from the catcher the API sends to, never from the page or the log.
// The full sign-up journey that uses the code is sign-up.spec.ts.

// Signed out: the kit's default is the worker account's session, which this
// journey must not have. The privacy prompt is already answered, as in the config.
test.use({
  storageState: {
    cookies: [],
    origins: [declinedConsent(authJourney.authOrigin)],
  },
});

const CONTINUE = /^continue$/iu;
const SIX_DIGITS = /^[0-9]{6}$/u;
const CODE_SUBJECT = /is your Barrels code/iu;

test("an emailed sign-in code reaches the mail catcher", {
  tag: "@journey-mail-catcher",
}, async ({ page, data, mailbox }) => {
  await requireJourneyApi();
  const email = data.email("catcher");
  const requestedAt = Date.now();
  await page.goto("/");
  await page.getByLabel("Email address").fill(email);
  await requireJourneyApi();
  await page.getByRole("button", { name: CONTINUE }).click();
  // The page moved to the code step: the request was accepted.
  await expect(page.getByLabel("Email code")).toBeVisible();

  const code = await mailbox.waitForCode({
    to: email,
    since: requestedAt - 5000,
    subject: CODE_SUBJECT,
  });
  expect(code).toMatch(SIX_DIGITS);
});
