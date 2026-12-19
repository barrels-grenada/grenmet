import type {
  BookingProviderOffer,
  BookingServicePublic,
} from "@barrelsgd/api-client";
import { describe, expect, it } from "vitest";
import type { OfferRow } from "./provider-offers";
import { offerInput, offerRows, ownPriceText } from "./provider-offers";

const CUT = "11111111-1111-4111-8111-111111111111";
const COLOUR = "22222222-2222-4222-8222-222222222222";
const TREAT = "33333333-3333-4333-8333-333333333333";
const PROVIDER = "44444444-4444-4444-8444-444444444444";

function service(
  overrides: Partial<BookingServicePublic> & Pick<BookingServicePublic, "id">
): BookingServicePublic {
  return {
    name: "Service",
    category: null,
    description: null,
    duration_min: 60,
    price_minor: 7000,
    deposit_minor: 0,
    ...overrides,
  } as BookingServicePublic;
}

function first(rows: OfferRow[]): OfferRow {
  const [row] = rows;
  if (!row) {
    throw new Error("expected a row");
  }
  return row;
}

function offer(
  serviceId: string,
  price: number | null,
  duration: number | null
): BookingProviderOffer {
  return {
    provider_id: PROVIDER,
    service_id: serviceId,
    price_minor: price,
    duration_min: duration,
    effective_price_minor: price ?? 0,
    effective_duration_min: duration ?? 0,
  };
}

describe("offerInput", () => {
  it("turns typed amounts into minor units and blanks into the service's own (null)", () => {
    expect(offerInput("25.50", "90")).toEqual({
      durationMin: 90,
      ok: true,
      priceMinor: 2550,
    });
    expect(offerInput("", "75")).toEqual({
      durationMin: 75,
      ok: true,
      priceMinor: null,
    });
    expect(offerInput("  ", "")).toEqual({
      durationMin: null,
      ok: true,
      priceMinor: null,
    });
  });

  it("accepts the API's limits and rejects one past them", () => {
    expect(offerInput("", "5")).toMatchObject({ ok: true, durationMin: 5 });
    expect(offerInput("", "720")).toMatchObject({ ok: true, durationMin: 720 });
    expect(offerInput("1000000", "")).toMatchObject({
      ok: true,
      priceMinor: 100_000_000,
    });
    expect(offerInput("", "4")).toMatchObject({ ok: false });
    expect(offerInput("", "721")).toMatchObject({ ok: false });
    expect(offerInput("1000000.01", "")).toMatchObject({
      ok: false,
      fields: { price: "Prices are at most 1,000,000." },
    });
  });

  it("names the field at fault and asks for whole minutes", () => {
    const result = offerInput("ten", "1.5");
    expect(result).toEqual({
      fields: {
        length: "Enter a whole number of minutes from 5 to 720.",
        price: "Enter the price as an amount like 25 or 25.50.",
      },
      message: "Check the highlighted fields.",
      ok: false,
    });
  });
});

describe("offerRows", () => {
  const services = [
    service({ id: CUT, name: "Cut", duration_min: 30, price_minor: 5000 }),
    service({
      id: COLOUR,
      name: "Colour",
      duration_min: 90,
      price_minor: 12_000,
    }),
    service({
      id: TREAT,
      name: "Treatment",
      duration_min: 45,
      price_minor: 8000,
    }),
  ];

  it("lists only the services the provider offers, in the business's order", () => {
    const rows = offerRows([TREAT, CUT], services, []);
    expect(rows.map((row) => row.name)).toEqual(["Cut", "Treatment"]);
  });

  it("shows the service's own values where there is no override", () => {
    const row = first(offerRows([CUT], services, []));
    expect(row).toMatchObject({
      baseDurationMin: 30,
      basePriceMinor: 5000,
      durationMin: 30,
      hasOverride: false,
      ownDurationMin: null,
      ownPriceMinor: null,
      priceMinor: 5000,
    });
  });

  it("uses the override for each field it sets and the service's for the other", () => {
    const rows = offerRows([COLOUR], services, [offer(COLOUR, 15_000, null)]);
    expect(first(rows)).toMatchObject({
      durationMin: 90,
      hasOverride: true,
      ownDurationMin: null,
      ownPriceMinor: 15_000,
      priceMinor: 15_000,
    });
    const lengthOnly = offerRows([COLOUR], services, [
      offer(COLOUR, null, 120),
    ]);
    expect(first(lengthOnly)).toMatchObject({
      durationMin: 120,
      hasOverride: true,
      priceMinor: 12_000,
    });
  });

  it("writes an override price as the text a person types back", () => {
    const set = first(
      offerRows([COLOUR], services, [offer(COLOUR, 15_050, null)])
    );
    const unset = first(offerRows([CUT], services, []));
    expect(ownPriceText(set)).toBe("150.50");
    expect(ownPriceText(unset)).toBe("");
  });
});
