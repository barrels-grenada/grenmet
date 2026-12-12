import { expect, test } from "@playwright/test";
import { createMailbox, mailboxUrl, processEnv } from "../../kit";
import { requireJourneyStack } from "../../kit/journey-guard";

// The journey signs in on the page with the emailed code, so it does not use the
// kit's signed-in storage state. The mail catcher is the local one only.
const mailbox = createMailbox(mailboxUrl(processEnv));

// The seeded cleaner the journey signs in as (apps/api/fastapi/scripts/seed_e2e_janitor.py,
// run by scripts/verification/e2e-api.sh prepare). E2E_JANITOR_EMAIL overrides it.
const API_URL = processEnv.E2E_API_ORIGIN ?? "http://127.0.0.1:8000";
const CLEANER_EMAIL = processEnv.E2E_JANITOR_EMAIL ?? "cleaner@example.com";
const SHIFT_LABEL = /.+, .+/u;

test("a cleaner signs in with the emailed code and sees a shift on Today", {
  tag: ["@journey-janitor-today", "@smoke"],
}, async ({ page }) => {
  // The page requests the code itself, so the guard runs here: nothing is sent
  // unless this is the journey stack (tests/kit/journey-guard.ts).
  await requireJourneyStack(API_URL);
  await page.goto("/");
  await page.getByRole("textbox", { name: "Email" }).fill(CLEANER_EMAIL);
  const sentAt = Date.now();
  await page.getByRole("button", { name: "Send code" }).click();
  await expect(page.getByText(`Code sent to ${CLEANER_EMAIL}.`)).toBeVisible();

  const code = await mailbox.waitForCode({
    to: CLEANER_EMAIL,
    since: sentAt,
  });
  await page.getByRole("textbox", { name: "Code from the email" }).fill(code);
  await page.getByRole("button", { name: "Sign in" }).click();

  await expect(page.getByLabel("Janitor")).toBeVisible();
  await expect(page.getByText("Today", { exact: true }).first()).toBeVisible();
  await expect(
    page.getByRole("region", { name: SHIFT_LABEL }).first()
  ).toBeVisible();
});
