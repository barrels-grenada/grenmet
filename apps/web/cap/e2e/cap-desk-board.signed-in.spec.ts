import { expect, test } from "@playwright/test";
import { deskContext } from "./desk-session";

// Read-only journey (#2902): the seeded staff account opens the CAP warning
// board on the browser-journeys stack. Nothing is created or changed.

const BOARD_HEADING = /^warning board$/iu;
const ERROR_BOUNDARY = /something went wrong/iu;
const DESK_URL = /\/desk$/u;

test("a staff member reads the warning board", {
  tag: ["@journey-cap-desk-board", "@smoke"],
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
    await expect(page).toHaveURL(DESK_URL);
    await expect(
      page.getByRole("heading", { level: 1, name: BOARD_HEADING })
    ).toBeVisible();
    await expect(page.getByText(ERROR_BOUNDARY)).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});
