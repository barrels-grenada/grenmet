import { describe, expect, it } from "vitest";
import { availability, isPurchasable, purchaseKey } from "./purchasable";

describe("isPurchasable", () => {
  it("is true only for the plan in the listed currency", () => {
    expect(
      isPurchasable(["bookings-monthly:XCD"], "bookings-monthly", "XCD")
    ).toBe(true);
    expect(
      isPurchasable(["bookings-monthly:USD"], "bookings-monthly", "XCD")
    ).toBe(false);
    expect(
      isPurchasable(["events-monthly:XCD"], "bookings-monthly", "XCD")
    ).toBe(false);
  });

  it("treats a missing or empty list as not purchasable", () => {
    expect(isPurchasable(undefined, "bookings-monthly", "XCD")).toBe(false);
    expect(isPurchasable(null, "bookings-monthly", "XCD")).toBe(false);
    expect(isPurchasable([], "bookings-monthly", "XCD")).toBe(false);
  });

  it("builds the plan_key:currency key", () => {
    expect(purchaseKey("bookings-monthly", "XCD")).toBe("bookings-monthly:XCD");
  });
});

describe("availability", () => {
  const base = ["bookings-monthly:XCD"];
  const all = [
    ...base,
    "bookings-monthly-extra-login:XCD",
    "bookings-monthly-premium:XCD",
  ];
  const one = { premium: false, staffLogins: 1 };

  it("is closed when the base plan is not listed", () => {
    expect(availability(undefined, "bookings-monthly", "XCD", one)).toBe(
      "closed"
    );
    expect(availability(all.slice(1), "bookings-monthly", "XCD", one)).toBe(
      "closed"
    );
  });

  it("is ready for one login with only the base price", () => {
    expect(availability(base, "bookings-monthly", "XCD", one)).toBe("ready");
  });

  it("needs the per-login price for more than one login", () => {
    const three = { premium: false, staffLogins: 3 };
    expect(availability(base, "bookings-monthly", "XCD", three)).toBe(
      "options"
    );
    expect(availability(all, "bookings-monthly", "XCD", three)).toBe("ready");
  });

  it("needs the Premium price for Premium", () => {
    const premium = { premium: true, staffLogins: 1 };
    expect(availability(base, "bookings-monthly", "XCD", premium)).toBe(
      "options"
    );
    const noPremium = [
      "bookings-monthly:XCD",
      "bookings-monthly-extra-login:XCD",
    ];
    expect(availability(noPremium, "bookings-monthly", "XCD", premium)).toBe(
      "options"
    );
    expect(availability(all, "bookings-monthly", "XCD", premium)).toBe("ready");
  });
});
