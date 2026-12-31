import type { Page } from "@playwright/test";
import { CHARGE, OTHER_AMOUNT, SHOPKEEPER_MENU } from "./app-words";
import { openFirstBusiness, requireTestAccount, signInToPwa } from "./pwa-app";
import { expectNoPageErrors } from "./signed-in-safe";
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
const EXACT = /^exact /iu;
const COMPLETE_SALE = /^complete sale$/iu;
const RECORDED = /^sale recorded\.$/iu;
const RECEIPT_HEADING = /^receipt (\S+)$/iu;
const VOID_SALE = /^void this sale$/iu;
const CONFIRM_VOID = /^yes, void the sale$/iu;
const NO_SALES = /^no sales yet today\.$/iu;
const SALES_LOADED = /^takings today$/iu;
// A live journey sale: "Receipt N ... 1.00", not "(voided)" and not a "(void)" receipt.
const LIVE_JOURNEY_SALE = /^receipt \S+ (?!\()(?=.*\b1\.00\b)/iu;
const LIVE_JOURNEY_SALE_NUMBER = /^receipt (\d+)$/iu;
// The span of a Today row that holds only "Receipt N" (the date is a sibling span).
const RECEIPT_LABEL = /^receipt \d+$/iu;
const MAX_SWEEP = 10;
const NO_BUSINESS = /has no business set up for shop keeper/iu;
const ERROR_BOUNDARY = /something went wrong/iu;

/**
 * Voids every live one-dollar sale listed on Today, one at a time. Used before
 * the journey (leftovers from a failed run) and after it (best effort). Bounded,
 * and each pass waits on the screen's own state, never on a fixed delay.
 */
async function voidLiveJourneySales(page: Page): Promise<void> {
  const nav = page.getByRole("navigation", { name: SHOPKEEPER_MENU });
  for (let pass = 0; pass < MAX_SWEEP; pass += 1) {
    await nav.getByRole("button", { name: TODAY_TAB }).click();
    await expect(
      page.getByText(SALES_LOADED).or(page.getByText(NO_SALES)).first()
    ).toBeVisible();
    const live = page.getByRole("button", { name: LIVE_JOURNEY_SALE });
    if ((await live.count()) === 0) return;
    // Read the span that holds the receipt label, not the whole button: its
    // sibling spans carry the date with no separator, so the button's text runs
    // "Receipt 12" into "18 Dec 2026".
    const label =
      (await live.first().getByText(RECEIPT_LABEL).first().textContent()) ?? "";
    const number = LIVE_JOURNEY_SALE_NUMBER.exec(label)?.[1];
    expect(number !== undefined, "the receipt has no number").toBe(true);
    await live.first().click();
    await page.getByRole("button", { name: VOID_SALE }).click();
    await page.getByRole("button", { name: CONFIRM_VOID }).click();
    // A confirmed void returns to the Today list at once (no detail screen):
    // wait for that sale to be listed as voided before the next pass.
    await expect(
      page.getByRole("button", {
        name: new RegExp(`^receipt ${number} \\(voided\\)`, "iu"),
      })
    ).toBeVisible();
  }
}

test.describe("Shop Keeper till", {
  // @staging-only: a phone app on Cloudflare Pages (3043), not in the journeys stack.
  tag: ["@journey-shopkeeper-sale", "@staging-only"],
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
    const nav = page.getByRole("navigation", { name: SHOPKEEPER_MENU });
    await openFirstBusiness(page, nav, NO_BUSINESS);
    await expect(nav.getByRole("button", { name: SELL_TAB })).toBeVisible();

    // Void any live sale an earlier failed run left behind.
    await voidLiveJourneySales(page);
    await nav.getByRole("button", { name: SELL_TAB }).click();

    // A custom amount needs no catalogue, so the journey does not depend on products.
    await page.getByRole("button", { name: OTHER_AMOUNT }).click();
    await page.getByLabel(WHAT_IS_IT).fill("Journey test sale");
    await page.getByLabel(PRICE).fill("1.00");
    await page.getByRole("button", { name: "Add to basket" }).click();
    await page.getByRole("button", { name: CHARGE }).click();
    await page.getByRole("button", { name: EXACT }).click();
    await page.getByRole("button", { name: COMPLETE_SALE }).click();

    // From here a live sale exists: it is voided whatever happens next.
    try {
      await expect(page.getByText(RECORDED)).toBeVisible();
      const receipt = page.getByRole("heading", { name: RECEIPT_HEADING });
      await expect(receipt).toBeVisible();
      const number = RECEIPT_HEADING.exec(
        (await receipt.textContent()) ?? ""
      )?.[1];
      expect(number !== undefined, "the receipt has no number").toBe(true);

      await voidLiveJourneySales(page);
      await expect(
        page.getByText(`Receipt ${number} (voided)`, { exact: true })
      ).toBeVisible();
      await expect(page.getByText(ERROR_BOUNDARY)).toHaveCount(0);
      expectNoPageErrors(errors);
    } finally {
      // Best effort and silent: the original failure must stay the one reported.
      await voidLiveJourneySales(page).catch(() => undefined);
    }
  });
});
