import { expect, test } from "@playwright/test";
import { processEnv } from "../../../../tests/kit";
import { freshStorageState } from "./fresh-session";
import { ACCOUNTS, REQUESTER_INDEX } from "./hr-accounts";
import { isJourneyStack } from "./journey-stack";

// A press without signal is refused at once and never goes out by itself later
// (src/lib/query-client.ts). The clock-in page stands for every mutation of the
// portal: the code typed here belongs to no clock point, so the API refuses the
// last press and the journey leaves no data behind.

const API_URL = processEnv.E2E_API_URL ?? "http://127.0.0.1:8000/api/v1";
const CLOCK_PATH = "/api/v1/hr/attendance/clock";
const CODE = "e2e-no-such-clock-point";
const NOT_SENT = /This was not sent and will not be sent later/u;

test("a clock-in pressed without signal is not sent when the network returns", {
  tag: "@journey-offline-press",
}, async ({ browser }) => {
  test.skip(
    !(await isJourneyStack(API_URL)),
    "Runs only against the browser-journeys API (scripts/verification/e2e-api.sh; fails in CI, #4342)."
  );
  const context = await browser.newContext({
    storageState: await freshStorageState(
      REQUESTER_INDEX,
      ACCOUNTS[REQUESTER_INDEX]
    ),
  });
  try {
    const page = await context.newPage();
    const sent: string[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === CLOCK_PATH) {
        sent.push(request.method());
      }
    });
    await page.goto("/hr/clock");
    const code = page.getByLabel("Clock point code");
    const press = page.getByRole("button", { name: "Clock in or out" });
    await expect(async () => {
      // Typed before the page is live, the text would be lost.
      await code.fill(CODE);
      await expect(press).toBeEnabled({ timeout: 1000 });
    }).toPass();

    await context.setOffline(true);
    await press.click();
    // One match only: the message is shown once per press.
    await expect(page.getByText(NOT_SENT)).toBeVisible();
    await expect(code).toHaveValue(CODE);
    await expect(press).toBeEnabled();

    // Back online. A held call would leave in the browser's "online" event, so
    // before the answer to a request that starts after it.
    await context.setOffline(false);
    await page.waitForFunction(() => navigator.onLine);
    expect(
      await page.evaluate(async () => (await fetch("/api/health")).status)
    ).toBe(200);
    expect(sent).toEqual([]);

    // The button works again: only this press is sent.
    const answer = page.waitForResponse(
      (response) => new URL(response.url()).pathname === CLOCK_PATH
    );
    await press.click();
    expect((await answer).ok()).toBe(false);
    expect(sent).toEqual(["POST"]);
  } finally {
    await context.close();
  }
});
