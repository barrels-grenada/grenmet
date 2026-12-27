import type { Locator, Page } from "@playwright/test";
import { devices, expect, test } from "@playwright/test";
import { REGISTER_OBSERVER } from "./eregister-accounts";
import {
  accountId,
  registerEntries,
  SYNOP_ENTRIES,
  saveAndApprove,
  withoutSending,
} from "./eregister-journey";
import { API_URL, freshStorageState } from "./fresh-session";
import { isJourneyStack } from "./journey-stack";

// An observer keys and approves an hour on a phone: a touch screen of 375 by 667
// points, the smallest phone the apps are tested for. Every box is reached with a
// finger, which fails when something lies over it, and every value is read back.

const HOURLY = "/wxproducts/hourly";
const APPROVED = /^Approved\./u;
const PHONE = { ...devices["Pixel 7"], viewport: { width: 375, height: 667 } };

/** What the form fills in or calculates; the rest of an entry was keyed. */
const NOT_KEYED = new Set([
  "day",
  "dew_point",
  "msl_pressure",
  "relative_humidity",
  "report_type",
  "source",
  "station_id",
  "station_pressure",
  "time_utc",
  "validation",
  "visibility",
  "wind_indicator",
]);

/** The page itself never scrolls sideways; only the tables in it do. */
async function expectNoSidewaysScroll(page: Page) {
  // Not innerWidth: on a phone that grows with a page that is too wide.
  const over = await page.evaluate(() => {
    const { clientWidth, scrollWidth } = document.documentElement;
    return scrollWidth - clientWidth;
  });
  expect(over).toBeLessThanOrEqual(0);
}

async function expectWhole(target: Locator) {
  await target.scrollIntoViewIfNeeded();
  await expect(target).toBeInViewport({ ratio: 1 });
}

test("an observer saves and approves an hour on a phone", {
  tag: ["@journey-eregister-phone", "@smoke"],
}, async ({ browser }) => {
  test.skip(
    !(await isJourneyStack(API_URL)),
    "Runs only against the browser-journeys API (scripts/verification/e2e-api.sh; fails in CI, #4342)."
  );
  const phone = await browser.newContext({
    ...PHONE,
    storageState: await freshStorageState(
      REGISTER_OBSERVER.index,
      REGISTER_OBSERVER.account
    ),
  });
  await withoutSending(browser, async () => {
    const observerId = await accountId(phone, REGISTER_OBSERVER.account.email);
    const page = await phone.newPage();
    await page.goto(HOURLY);
    const start = page.getByRole("button", { name: "New observation" });
    await expect(start).toBeVisible();
    await expectNoSidewaysScroll(page);
    await start.tap();

    for (const [label, value] of SYNOP_ENTRIES) {
      const box = page.getByLabel(label, { exact: true });
      await box.tap();
      await expect(box).toBeFocused();
      await page.keyboard.type(value);
      await expect(box).toHaveValue(value);
      await expectWhole(box);
    }
    // No box took a digit that was meant for another one.
    for (const [label, value] of SYNOP_ENTRIES) {
      await expect(page.getByLabel(label, { exact: true })).toHaveValue(value);
    }
    await expectNoSidewaysScroll(page);

    const draft = page.getByRole("button", { name: "Save draft", exact: true });
    await expectWhole(draft);
    await draft.tap();
    await expect(
      page.getByRole("status").filter({ hasText: "Draft saved." })
    ).toBeVisible();
    expect(await registerEntries(phone)).toMatchObject([
      { actor_id: observerId, state: "draft" },
    ]);

    await expectWhole(
      page.getByRole("button", { name: "Save and approve", exact: true })
    );
    await saveAndApprove(page, (button) => button.tap());
    await expectWhole(page.getByRole("status").filter({ hasText: APPROVED }));
    await expectNoSidewaysScroll(page);

    const entries = await registerEntries(phone);
    expect(entries).toMatchObject([
      { actor_id: observerId, qc_by: observerId, state: "accepted" },
    ]);
    const filled = Object.entries(entries[0]?.body ?? {}).filter(
      ([key, value]) => value !== "" && !NOT_KEYED.has(key)
    );
    expect(Object.fromEntries(filled)).toEqual({
      air_temp: "271",
      barometer_reading: "1013.5",
      observer_initials: "RO",
      total_cloud: "6",
      visibility_km: "10",
      wet_bulb: "0230",
      wind_dir: "07",
      wind_speed: "14",
    });

    // After a reload the hour is there to read, on the same phone.
    await page.reload();
    await expect(page.getByText("271", { exact: true }).first()).toBeVisible();
    await expectNoSidewaysScroll(page);
    await phone.close();
  });
});
