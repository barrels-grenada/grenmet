import type { Browser, Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { processEnv } from "../../../../tests/kit";
import { isLoopbackApi } from "../../../../tests/kit/accounts";
import {
  ORIGIN,
  REGISTER_OBSERVER,
  REGISTER_REVIEWER,
} from "./eregister-accounts";
import {
  registerEntries,
  runRegisterStack,
  SYNOP_ENTRIES,
} from "./eregister-journey";
import { API_URL, freshStorageState } from "./fresh-session";
import { isJourneyStack } from "./journey-stack";

const PAGE = "/wxproducts/hourly/old";
const DAY = "2001-06-30";
const SHEET_HEADER = [
  "YEAR,MONTH,DAY,HOUR (LST),Total cloud Amt.,Wind indicator,DIRECTION,SPEED",
  "VISIBILITY,Weather Indicator,PRESENT WEATHER,PAST WEATHER,SEA LEVEL PRESSURE",
  "Dry Bulb,Wet Bulb,Vapour Pressure,Relative humidity,Dew Point,Total amt. Nh",
  "Form of CL,Form of CM,Form of CH,Amount,Form,Height,Indicator,Amount,Form",
  "Height,Amount,Form,Height,Amount,Form,Height,REMARKS,909Spspsp",
].join(",");
/** A made-up row; the total cloud amount of 12 in the second one is no code. */
const sheetRow = (hour: number, cloud = 6) =>
  `2001,6,30,${hour},${cloud},4,8,9,67,1,6,22,140,302,268,290.2,77.3,256.4,4,8,4,3,2,8,48,8,4,6,120,0,0,0,0,0,0,HZ,0`;
const SHEET = [SHEET_HEADER, sheetRow(12), sheetRow(13, 12)].join("\n");

async function pageOf(
  browser: Browser,
  person: typeof REGISTER_OBSERVER
): Promise<Page> {
  const context = await browser.newContext({
    baseURL: ORIGIN,
    storageState: await freshStorageState(person.index, person.account),
  });
  const page = await context.newPage();
  await page.goto(PAGE);
  return page;
}

test("an observer enters old hours and a second person approves them", {
  tag: ["@journey-eregister-old-hours"],
}, async ({ browser, baseURL }) => {
  const upstream =
    processEnv.AUTH_API_URL || processEnv.NEXT_PUBLIC_API_URL || API_URL;
  if (![baseURL ?? ORIGIN, API_URL, upstream].every(isLoopbackApi)) {
    throw new Error("The old hours journey requires local addresses.");
  }
  test.skip(
    !(await isJourneyStack(API_URL)),
    "Runs only against the browser-journeys API (scripts/verification/e2e-api.sh; fails in CI, #4342)."
  );
  runRegisterStack("reset-wis2");
  const observer = await pageOf(browser, REGISTER_OBSERVER);
  const reviewer = await pageOf(browser, REGISTER_REVIEWER);
  try {
    await observer.getByRole("button", { name: "Upload a sheet" }).click();
    await observer.getByLabel("Hourly sheet of one month").setInputFiles({
      buffer: Buffer.from(SHEET),
      mimeType: "text/csv",
      name: "june-2001.csv",
    });
    await observer.getByRole("button", { name: "Check the file" }).click();
    await expect(
      observer.getByText("1 hour of 2001-06 can be saved.")
    ).toBeVisible();
    await expect(observer.getByText("Rows with a problem (1)")).toBeVisible();
    await observer
      .getByRole("button", { name: "Send 1 hour for approval" })
      .click();
    await expect(
      observer.getByText("Another person has to approve them.")
    ).toBeVisible();

    await observer
      .getByRole("button", { name: "Type or correct an hour" })
      .click();
    await observer.getByLabel("Date (UTC)").fill(DAY);
    await observer.getByLabel("Hour (UTC)").selectOption("14");
    await observer.getByRole("button", { name: "Open this hour" }).click();
    for (const [label, value] of SYNOP_ENTRIES) {
      await observer.getByLabel(label, { exact: true }).fill(value);
    }
    // A link does not drop the typed hour without asking.
    await observer.getByRole("link", { name: "Back to the register" }).click();
    await observer.getByRole("button", { name: "Stay here" }).click();
    await expect(observer).toHaveURL(new RegExp(`${PAGE}$`, "u"));
    await observer.getByRole("button", { name: "Send for approval" }).click();
    await expect(observer.getByText(`${DAY} 14:00 UTC is saved`)).toBeVisible();

    // Nobody approves their own hours, and a waiting hour is not in the register.
    await observer
      .getByRole("button", { exact: true, name: "Approve" })
      .click();
    await observer.getByRole("button", { name: `${DAY} (2)` }).click();
    await expect(
      observer.getByRole("button", { name: "Approve 2 hours" })
    ).toHaveCount(0);
    expect(await registerEntries(observer.context())).toEqual([]);

    await reviewer.reload();
    await reviewer.getByRole("button", { name: `${DAY} (2)` }).click();
    await expect(reviewer.getByText("june-2001.csv, row 2")).toBeVisible();
    await reviewer.getByRole("button", { name: "Approve 2 hours" }).click();
    await expect(
      reviewer.getByText("2 hours approved and kept as archive records.")
    ).toBeVisible();
    await expect(
      reviewer.getByText("No old hours are waiting for approval.")
    ).toBeVisible();
    const rows = await registerEntries(reviewer.context());
    expect(rows.map((row) => row.state)).toEqual(["historical", "historical"]);
    for (const row of rows) {
      const sends = await reviewer.request.get(
        `/api/v1/eregister/observations/${row.id}/sends`
      );
      expect(await sends.json()).toMatchObject({ sends: [] });
    }

    // A correction of a kept hour goes the same way: one person, then another.
    await observer
      .getByRole("button", { name: "Type or correct an hour" })
      .click();
    // The next hour is open for typing.
    await observer.getByRole("button", { name: "Choose another hour" }).click();
    await observer.getByLabel("Date (UTC)").fill(DAY);
    await observer.getByLabel("Hour (UTC)").selectOption("14");
    await observer.getByRole("button", { name: "Open this hour" }).click();
    const [label, value] = SYNOP_ENTRIES[0];
    await expect(observer.getByLabel(label, { exact: true })).toHaveValue(
      value
    );
    await observer.getByLabel("REMARKS").first().fill("Corrected remark");
    await observer
      .getByLabel("Reason for the correction (required)")
      .fill("The remark was left out");
    await observer.getByRole("button", { name: "Send for approval" }).click();
    await expect(
      observer.getByText(`The correction of ${DAY} 14:00 UTC waits`)
    ).toBeVisible();
    expect(await registerEntries(observer.context())).toEqual(rows);

    await reviewer.reload();
    await reviewer.getByRole("button", { name: `${DAY} (1)` }).click();
    const corrections = reviewer.getByRole("region", { name: "Corrections" });
    await expect(
      corrections.getByText("Reason: The remark was left out")
    ).toBeVisible();
    await expect(
      corrections.getByText("empty becomes Corrected remark")
    ).toBeVisible();
    await expect(corrections.getByRole("listitem")).toHaveCount(1);
    await reviewer.getByRole("button", { name: "Approve 1 hour" }).click();
    await expect(
      reviewer.getByText("1 hour approved and kept as archive records.")
    ).toBeVisible();
    const after = await registerEntries(reviewer.context());
    expect(after.map((row) => row.state).sort()).toEqual([
      "historical",
      "historical",
      "superseded",
    ]);
  } finally {
    await observer.context().close();
    await reviewer.context().close();
    runRegisterStack("reset-wis2");
  }
});
