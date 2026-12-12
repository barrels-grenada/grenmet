import { expect, test } from "@playwright/test";

// The seeded gate (apps/api/fastapi/src/ticketing/e2e_seed.py): a pairing with a
// fixed placeholder secret that allows typed numbers, and one valid ticket.
// There is no camera in the journey, so the ticket is scanned the way a gate
// worker does when a barcode will not read: by typing its printed number.
const PAIRING_SECRET = "e2e-gate-pairing-secret-0000000000000000001";
const TICKET_NUMBER = "901";
const ADMITTED_AT = /Admitted at .* through Journey gate\./u;
const ADMISSIONS = /\/ticketing\/public\/admissions$/u;

test("a ticket is admitted once, then refused as already admitted", {
  tag: ["@journey-scan-twice", "@smoke"],
}, async ({ page }) => {
  await page.goto(`/#pair=${PAIRING_SECRET}`);
  await expect(
    page.getByRole("heading", { name: "Journey test event" })
  ).toBeVisible();

  async function typeAndCheck() {
    await page.getByRole("button", { name: "Type a number" }).click();
    await page
      .getByRole("textbox", { name: "Printed number" })
      .fill(TICKET_NUMBER);
    const answered = page.waitForResponse(
      (response) =>
        ADMISSIONS.test(response.url()) &&
        response.request().method() === "POST"
    );
    await page.getByRole("button", { name: "Check ticket" }).click();
    return (await answered).json() as Promise<{ outcome: string }>;
  }

  // First scan: the server admits it (the green screen clears itself after a
  // second, so the answer is read from the response, not the screen).
  expect((await typeAndCheck()).outcome).toBe("admitted");

  // Second scan: refused, and the screen stays until the worker taps Scan next.
  expect((await typeAndCheck()).outcome).toBe("already_admitted");
  await expect(
    page.getByRole("heading", { name: "Already admitted" })
  ).toBeVisible();
  await expect(page.getByText(ADMITTED_AT)).toBeVisible();
  await page.getByRole("button", { name: "Scan next" }).click();
  await expect(
    page.getByRole("heading", { name: "Already admitted" })
  ).toBeHidden();
});
