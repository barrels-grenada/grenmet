import { openFirstBusiness, requireTestAccount, signInToPwa } from "./pwa-app";
import { expect, test, watchPageErrors } from "./staging";

/**
 * Journey (#2697, after #3327 put the Pages projects on their hosts): the
 * staging test account signs in to Shop Keeper through auth, records a one
 * dollar cash sale with a custom amount, sees the receipt, then voids that
 * sale from Today so the business's takings stay at nil. This is a write on
 * staging, to the test account's own business; it needs a business with Shop
 * Keeper switched on for that account (an owner step, docs/deployment.md).
 */

const WHAT_IS_IT = /what is it/iu;
const PRICE = /^price \(xcd\)$/iu;
const SELL_TAB = /^sell$/iu;
const TODAY_TAB = /^today$/iu;
const CHARGE = /^charge /iu;
const EXACT = /^exact /iu;
const COMPLETE_SALE = /^complete sale$/iu;
const RECORDED = /^sale recorded\.$/iu;
const RECEIPT_HEADING = /^receipt (\S+)$/iu;
const VOID_SALE = /^void this sale$/iu;
const CONFIRM_VOID = /^yes, void the sale$/iu;
const VOIDED = /this sale was voided/iu;
const NO_BUSINESS = /has no business set up for shop keeper/iu;
const ERROR_BOUNDARY = /something went wrong/iu;

test.describe("Shop Keeper till", {
  tag: "@journey-shopkeeper-sale",
}, () => {
  test("the test account signs in, completes a cash sale and voids it", async ({
    page,
    account,
    requireAccount,
    stagingDomain,
  }) => {
    if (!requireTestAccount(account, requireAccount)) return;
    const errors = watchPageErrors(page);

    await signInToPwa(page, account, stagingDomain, "shopkeeper");
    const nav = page.getByRole("navigation", { name: "Shop Keeper" });
    await openFirstBusiness(page, nav, NO_BUSINESS);
    await expect(nav.getByRole("button", { name: SELL_TAB })).toBeVisible();

    // A custom amount needs no catalogue, so the journey does not depend on products.
    await page.getByLabel(WHAT_IS_IT).fill("Journey test sale");
    await page.getByLabel(PRICE).fill("1.00");
    await page.getByRole("button", { name: "Add to basket" }).click();
    await page.getByRole("button", { name: CHARGE }).click();
    await page.getByRole("button", { name: EXACT }).click();
    await page.getByRole("button", { name: COMPLETE_SALE }).click();

    await expect(page.getByText(RECORDED)).toBeVisible();
    const receipt = page.getByRole("heading", { name: RECEIPT_HEADING });
    await expect(receipt).toBeVisible();
    const number = RECEIPT_HEADING.exec(
      (await receipt.textContent()) ?? ""
    )?.[1];
    expect(number).toBeTruthy();

    // Clean up: void the sale from Today.
    await nav.getByRole("button", { name: TODAY_TAB }).click();
    await page
      .getByRole("button")
      .filter({
        has: page.getByText(`Receipt ${number}`, { exact: true }),
      })
      .click();
    await page.getByRole("button", { name: VOID_SALE }).click();
    await page.getByRole("button", { name: CONFIRM_VOID }).click();
    await expect(page.getByText(VOIDED)).toBeVisible();
    await expect(page.getByText(ERROR_BOUNDARY)).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});
