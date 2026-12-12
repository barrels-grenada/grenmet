import { describe, expect, it } from "vitest";
import { formatXcd, newMonthlyMinor } from "./bookings-price-notice";
import { renderTemplate } from "./render";

const base = {
  baseMonthlyMinor: 2000,
  businessName: "Example Salon",
  companyName: "Barrels Grenada",
  extraLoginMonthlyMinor: 1000,
  firstInvoiceDate: "15 January 2027",
  planUrl: "https://bookings.example.test/studio/example-salon/plan",
  postalAddress: "Barrels Grenada, St. George's, Grenada",
  premiumMessagesIncluded: 200,
  premiumMonthlyMinor: 3000,
  previousMonthlyMinor: 3000,
  recipientFirstName: "Ann",
  senderFirstName: "Eugine",
  staffLogins: 3,
};

describe("bookings-price-notice template", () => {
  it("states the rise for a three-login business and the date", async () => {
    const { html, subject, text } = await renderTemplate(
      "bookings-price-notice",
      base
    );
    expect(subject).toBe("Barrels Bookings pricing from 15 January 2027");
    expect(text).toContain("from XCD 30 to XCD 40");
    expect(text).toContain("XCD 20 a month, plus XCD 10 a month");
    expect(html).toContain(base.planUrl);
  });

  it("says nothing is taken away and Premium is new features only", async () => {
    const { text } = await renderTemplate("bookings-price-notice", base);
    expect(text).toContain(
      "email reminders, your brand colour and the waitlist"
    );
    expect(text).toContain("200 messages a month included");
    expect(text).toContain("You only pay for it if you choose it");
  });

  it.each([
    [1, "XCD 20", "changes from XCD 30 to XCD 20"],
    [2, "XCD 30", "your price stays XCD 30 a month"],
  ])("reads right for %i login(s)", async (staffLogins, total, phrase) => {
    expect(formatXcd(newMonthlyMinor({ ...base, staffLogins }))).toBe(total);
    const { text } = await renderTemplate("bookings-price-notice", {
      ...base,
      staffLogins,
    });
    expect(text).toContain(phrase);
  });

  it("formats cents and refuses missing or bad fields", async () => {
    expect(formatXcd(1250)).toBe("XCD 12.50");
    await expect(
      renderTemplate("bookings-price-notice", { ...base, staffLogins: 0 })
    ).rejects.toThrow("staffLogins must be at least 1");
    await expect(
      renderTemplate("bookings-price-notice", { ...base, planUrl: "" })
    ).rejects.toThrow("requires planUrl");
    await expect(
      renderTemplate("bookings-price-notice", {
        ...base,
        baseMonthlyMinor: "2000",
      })
    ).rejects.toThrow("baseMonthlyMinor must be a whole number");
  });

  it("drops an unsafe plan link instead of rendering it", async () => {
    const { html } = await renderTemplate("bookings-price-notice", {
      ...base,
      planUrl: "javascript:alert(1)",
    });
    expect(html).not.toContain("javascript:");
  });
});
