import { describe, expect, it } from "vitest";
import type { CartLine } from "@/lib/cart";
import {
  addLine,
  cartTotal,
  itemCount,
  MAX_QUANTITY,
  overCeiling,
  setQuantity,
  toSaleBody,
  vatRateBp,
} from "@/lib/cart";

const MILK: CartLine = {
  kind: "unit",
  key: "k1",
  productId: "p1",
  unitId: "u1",
  unitName: "each",
  name: "Milk",
  unitPriceMinor: 1250,
  zeroRated: false,
  quantity: 1,
};
const CUSTOM: CartLine = {
  kind: "custom",
  key: "k2",
  description: "Repair",
  unitPriceMinor: 5000,
  quantity: 1,
};
const VAT = { registered: true, standardRateBp: 1500 };

describe("cart", () => {
  it("merges the same unit at the same price", () => {
    const cart = addLine(addLine([], MILK), { ...MILK, key: "k9" });
    expect(cart).toHaveLength(1);
    expect(cart[0]?.quantity).toBe(2);
  });

  it("keeps a different price on its own line", () => {
    const cart = addLine(addLine([], MILK), {
      ...MILK,
      key: "k9",
      unitPriceMinor: 1000,
    });
    expect(cart).toHaveLength(2);
  });

  it("totals quantity times price", () => {
    const cart = addLine(addLine(addLine([], MILK), MILK), CUSTOM);
    expect(cartTotal(cart)).toBe(2 * 1250 + 5000);
    expect(itemCount(cart)).toBe(3);
  });

  it("removes a line at zero and caps the quantity", () => {
    const cart = addLine([], MILK);
    expect(setQuantity(cart, "k1", 0)).toEqual([]);
    expect(setQuantity(cart, "k1", MAX_QUANTITY + 5)[0]?.quantity).toBe(
      MAX_QUANTITY
    );
  });

  it("flags a basket over the server ceiling", () => {
    const big = { ...CUSTOM, unitPriceMinor: 1_000_000_000, quantity: 2 };
    expect(overCeiling([big])).toBe(true);
    expect(overCeiling([CUSTOM])).toBe(false);
  });

  it("derives the VAT rate the way the server does", () => {
    expect(vatRateBp(MILK, VAT)).toBe(1500);
    expect(vatRateBp({ ...MILK, zeroRated: true }, VAT)).toBe(0);
    expect(vatRateBp(CUSTOM, VAT)).toBe(1500);
    expect(vatRateBp(MILK, { registered: false, standardRateBp: 1500 })).toBe(
      0
    );
  });

  it("builds the sale body with the client id and cash", () => {
    const body = toSaleBody([MILK, CUSTOM], VAT, "sale-id", 10_000);
    expect(body).toEqual({
      id: "sale-id",
      tendered_minor: 10_000,
      lines: [
        {
          product_unit_id: "u1",
          quantity: 1,
          unit_price_minor: 1250,
          vat_rate_bp: 1500,
        },
        {
          description: "Repair",
          quantity: 1,
          unit_price_minor: 5000,
          vat_rate_bp: 1500,
        },
      ],
    });
  });
});
