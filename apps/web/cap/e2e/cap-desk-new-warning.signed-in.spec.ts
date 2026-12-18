import { expect, test } from "@playwright/test";
import { deskContext } from "./desk-session";

// Read-only journey (#2902): a staff member with create rights opens the new
// warning editor from the board. The editor is opened, not saved, so no draft is
// written.

const NEW_WARNING = /^new warning$/iu;
const NEW_WARNING_URL = /\/desk\/new$/u;
const BACK_TO_BOARD = /^back to the board$/iu;
const ERROR_BOUNDARY = /something went wrong/iu;

test("a forecaster opens the new warning editor from the board", {
  tag: "@journey-cap-desk-new-warning",
}, async ({ browser }) => {
  const context = await deskContext(browser);
  test.skip(
    !context,
    "Not the browser-journeys API (#4342, review by 2027-01-31)."
  );
  if (!context) return;
  try {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));

    await page.goto("/desk");
    await page.getByRole("link", { name: NEW_WARNING }).first().click();
    await expect(page).toHaveURL(NEW_WARNING_URL);
    await expect(
      page.getByRole("heading", { level: 1, name: NEW_WARNING })
    ).toBeVisible();
    await expect(page.getByRole("link", { name: BACK_TO_BOARD })).toBeVisible();
    await expect(page.getByText(ERROR_BOUNDARY)).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});
