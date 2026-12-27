import { expect, test } from "@playwright/test";
import {
  createMailbox,
  declinedConsent,
  mailboxUrl,
  processEnv,
} from "../../kit";
import { requireJourneyStack } from "../../kit/journey-guard";

// The journey signs in at the auth app with the emailed code (ADR-0086), so it
// does not use the kit's signed-in storage state. The mail catcher is the local one only.
const mailbox = createMailbox(mailboxUrl(processEnv));

// The seeded cleaner the journey signs in as (apps/api/fastapi/scripts/seed_e2e_janitor.py,
// run by scripts/verification/e2e-api.sh prepare). E2E_JANITOR_EMAIL overrides it.
const API_URL = processEnv.E2E_API_ORIGIN ?? "http://127.0.0.1:8000";
const CLEANER_EMAIL = processEnv.E2E_JANITOR_EMAIL ?? "cleaner@example.com";
const AUTH_ORIGIN = "http://localhost:3000";
const CONTINUE = /^continue$/iu;
const CODE_SUBJECT = /is your Barrels code/iu;
const AGREE_URL = /\/agree(\?|$)/u;
const SHIFT_LABEL = /.+, .+/u;

// Signed out, with the privacy prompt already answered on the auth app.
test.use({
  storageState: { cookies: [], origins: [declinedConsent(AUTH_ORIGIN)] },
});

test("a cleaner signs in at auth.barrels.gd with the emailed code and sees a shift on Today", {
  tag: ["@journey-janitor-today", "@smoke"],
}, async ({ page }) => {
  // The auth page requests the code itself, so the guard runs here and again before
  // each send: nothing goes out unless this is the journey stack
  // (tests/kit/journey-guard.ts).
  await requireJourneyStack(API_URL);
  await page.goto("/");
  await page.getByRole("button", { name: "Sign in with Barrels" }).click();

  // The round trip: the sign-in page of the auth app, then back to the phone app.
  await page.waitForURL(`${AUTH_ORIGIN}/**`);
  const sentAt = Date.now();
  await page.getByLabel("Email address").fill(CLEANER_EMAIL);
  await requireJourneyStack(API_URL);
  await page.getByRole("button", { name: CONTINUE }).click();
  await expect(page.getByLabel("Email code")).toBeVisible();
  const code = await mailbox.waitForCode({
    to: CLEANER_EMAIL,
    since: sentAt - 1000,
    subject: CODE_SUBJECT,
  });
  await requireJourneyStack(API_URL);
  await page.getByLabel("Email code").fill(code);

  // A seeded account has not agreed to the current Terms yet: answer that screen.
  await page.waitForURL(
    (url) => url.origin === "http://localhost:3061" || AGREE_URL.test(url.href)
  );
  if (AGREE_URL.test(page.url())) {
    await page.getByRole("button", { name: "Agree", exact: true }).click();
  }
  await page.waitForURL("http://localhost:3061/");

  await expect(page.getByLabel("Janitor")).toBeVisible();
  await expect(page.getByText("Today", { exact: true }).first()).toBeVisible();
  await expect(
    page.getByRole("region", { name: SHIFT_LABEL }).first()
  ).toBeVisible();
});
