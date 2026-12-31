// The basket that has not been charged yet, kept through a restart of the app
// (packages/pwa-kit/src/lib/draft.ts). A sale that was sent is something else: see
// sale-attempt.ts. A kept basket holds yesterday's or this morning's prices, so it
// comes back only against the products as they are now.

import type { DraftSlot } from "@barrelsgd/pwa-kit/lib/draft";
import { draftSlot } from "@barrelsgd/pwa-kit/lib/draft";
import type { Cart } from "@/lib/cart";
import { MAX_SALE_LINES } from "@/lib/cart";
import { isLine } from "@/lib/sale-attempt";
import type { Catalogue, TillProduct } from "@/lib/sales-api";
import { browserLocalStorage } from "@/lib/session";
import { SHOP_APP } from "@/lib/shop-api";

export interface BasketDraft {
  readonly cart: Cart;
  /** Each product's own price when the basket was filled, by product id. */
  readonly prices: Readonly<Record<string, number>>;
}

function parseBasket(value: unknown): BasketDraft | null {
  const row = value as Partial<BasketDraft> | null;
  return Array.isArray(row?.cart) &&
    row.cart.length <= MAX_SALE_LINES &&
    row.cart.every(isLine) &&
    typeof row.prices === "object" &&
    row.prices !== null
    ? (row as BasketDraft)
    : null;
}

export function basketSlot(
  userId: string | null,
  businessId: string
): DraftSlot<BasketDraft> {
  return draftSlot({
    app: SHOP_APP,
    parse: parseBasket,
    scope: `${businessId}.basket`,
    storage: browserLocalStorage(),
    userId,
  });
}

function productsOf(catalogue: Catalogue): Map<string, TillProduct> {
  return new Map(
    [...catalogue.favourites, ...catalogue.products].map((one) => [one.id, one])
  );
}

/** What to keep, or null for an empty basket. */
export function basketDraft(
  cart: Cart,
  catalogue: Catalogue
): BasketDraft | null {
  const products = productsOf(catalogue);
  const prices: Record<string, number> = {};
  for (const line of cart) {
    const price =
      line.kind === "unit" ? products.get(line.productId)?.priceMinor : null;
    if (line.kind === "unit" && typeof price === "number") {
      prices[line.productId] = price;
    }
  }
  return cart.length === 0 ? null : { cart, prices };
}

/**
 * The kept basket on today's products. A line whose product is gone, or has another
 * price or VAT rule now, is taken out and named: an old price is never charged.
 */
export function openBasket(
  kept: BasketDraft,
  catalogue: Catalogue
): { readonly cart: Cart; readonly removed: readonly string[] } {
  const products = productsOf(catalogue);
  const removed: string[] = [];
  const cart = kept.cart.filter((line) => {
    if (line.kind === "custom") {
      return true;
    }
    const product = products.get(line.productId);
    const same =
      product !== undefined &&
      product.priceMinor === kept.prices[line.productId] &&
      product.zeroRated === line.zeroRated;
    if (!same) {
      removed.push(line.name);
    }
    return same;
  });
  return { cart, removed: [...new Set(removed)] };
}

/** What the till says above a basket that came back. */
export function basketWords(removed: readonly string[]): string {
  const kept = "Your basket was kept. Check it before you charge.";
  return removed.length === 0
    ? kept
    : `${kept} Taken out because the price or product changed: ${removed.join(", ")}. Add it again.`;
}
