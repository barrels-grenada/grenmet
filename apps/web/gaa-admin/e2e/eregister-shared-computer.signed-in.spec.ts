import type { BrowserContext, Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { REGISTER_OBSERVER, REGISTER_REVIEWER } from "./eregister-accounts";
import {
  accountId,
  enterSynop,
  registerEntries,
  saveAndApprove,
  withoutSending,
} from "./eregister-journey";
import { API_URL, freshStorageState } from "./fresh-session";
import { isJourneyStack } from "./journey-stack";

// The computer of the weather office: one browser, one person after the other. The
// observer types an hour and leaves the page open, then the next person signs in on
// the same computer. No step may put the name of one on the work of the other.
// Signing in goes through the auth app, which this suite does not start: here the
// session cookie of the next person takes the place of the one before, as it does
// after a real sign-in, and the pages that are open stay open.

const HOURLY = "/wxproducts/hourly";
const AIR = "Air Temperature (TTT)";
const INITIALS = "Observer (Initial)";
const NEXT_AIR = "284";
const REFUSED = /^Not done: Register Reviewer is signed in now$/u;
const HELD_BY_NEXT = /by Register Reviewer is approved/u;

type Person = typeof REGISTER_OBSERVER;

/** `person` signs in on this computer. Returns the id of the account. */
async function signIn(
  context: BrowserContext,
  { account, index }: Person
): Promise<string> {
  const browser = context.browser();
  if (!browser) throw new Error("The context has no browser.");
  const own = await browser.newContext({
    storageState: await freshStorageState(index, account),
  });
  await context.addCookies(await own.cookies());
  await own.close();
  return await accountId(context, account.email);
}

const box = (page: Page, label: string) =>
  page.getByLabel(label, { exact: true });

test("two people on one computer each save only under their own name", {
  tag: ["@journey-eregister-shared-computer", "@smoke"],
}, async ({ browser, context }) => {
  test.skip(
    !(await isJourneyStack(API_URL)),
    "Runs only against the browser-journeys API (scripts/verification/e2e-api.sh; fails in CI, #4342)."
  );
  // The hour stays the same for both, also when the test runs over a full hour.
  await context.clock.setFixedTime(new Date());
  await withoutSending(browser, async () => {
    const observerId = await signIn(context, REGISTER_OBSERVER);
    const left = await context.newPage();
    await left.goto(HOURLY);
    await enterSynop(left);
    await expect(box(left, INITIALS)).toHaveValue("RO");

    const nextId = await signIn(context, REGISTER_REVIEWER);
    expect(nextId).not.toBe(observerId);

    // The page of the observer saves nothing now, and says who is signed in.
    const refused = left.getByRole("alertdialog", { name: REFUSED });
    for (const name of ["Save draft", "Save and approve"]) {
      await left.getByRole("button", { name, exact: true }).click();
      await expect(refused).toBeVisible();
      await refused.getByRole("button", { name: "Close" }).click();
      await expect(refused).toBeHidden();
    }
    expect(await registerEntries(context)).toEqual([]);
    await expect(box(left, AIR)).toHaveValue("271");

    // The next person opens the register: an empty form with their own initials.
    const next = await context.newPage();
    await next.goto(HOURLY);
    await next.getByRole("button", { name: "New observation" }).click();
    await expect(box(next, INITIALS)).toHaveValue("RR");
    await expect(box(next, AIR)).toHaveValue("");
    await next.getByRole("button", { name: "Observation archive" }).click();
    await enterSynop(next);
    await box(next, AIR).fill(NEXT_AIR);
    // The station's fixed pressure amounts load after the form, and the form
    // drops a question that was opened before they arrive.
    await expect(next.getByLabel("QFE amount (hPa)")).toHaveValue("0.3");
    await saveAndApprove(next);
    const nextEntry = {
      actor_id: nextId,
      body: expect.objectContaining({
        air_temp: NEXT_AIR,
        observer_initials: "RR",
      }),
      qc_by: nextId,
      state: "accepted",
    };
    expect(await registerEntries(context)).toEqual([
      expect.objectContaining(nextEntry),
    ]);

    // The observer signs in again and goes back to the page that was left open. The
    // hour is taken by now: the page says by whom, and replaces it only when asked.
    await signIn(context, REGISTER_OBSERVER);
    await left.bringToFront();
    await expect(box(left, AIR)).toHaveValue("271");
    await left.getByRole("button", { name: "Save draft", exact: true }).click();
    const replace = left.getByRole("alertdialog", {
      name: "Confirm replacement",
    });
    await expect(replace).toContainText(HELD_BY_NEXT);
    await replace.getByRole("button", { name: "Go back" }).click();
    expect(await registerEntries(context)).toEqual([
      expect.objectContaining(nextEntry),
    ]);

    await left.getByRole("button", { name: "Save draft", exact: true }).click();
    await replace
      .getByRole("button", { name: "Replace it with my values" })
      .click();
    await expect(
      left.getByRole("status").filter({ hasText: "Draft saved." })
    ).toBeVisible();
    const entries = await registerEntries(context);
    expect(entries).toHaveLength(2);
    expect(entries).toContainEqual(
      expect.objectContaining({
        actor_id: observerId,
        body: expect.objectContaining({
          air_temp: "271",
          observer_initials: "RO",
        }),
        state: "draft",
      })
    );
    expect(entries).toContainEqual(
      expect.objectContaining({
        actor_id: nextId,
        body: nextEntry.body,
        state: "superseded",
      })
    );
  });
});
