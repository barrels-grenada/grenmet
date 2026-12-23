import { describe, expect, it } from "vitest";
import { accessForPath, canOpen } from "./console-access";

const holder = (...keys: string[]) => ({ isSuperuser: false, keys });

describe("accessForPath", () => {
  it("reader can list organisations", () => {
    const reader = holder(
      "app.barrels-admin.access",
      "organisations.platform.read"
    );
    expect(accessForPath("/organisations")).toBe("organisations.platform.read");
    expect(canOpen(reader, accessForPath("/organisations"))).toBe(true);
  });

  it("reader cannot open organisation subpages", () => {
    const reader = holder(
      "app.barrels-admin.access",
      "organisations.platform.read",
      "organisations.platform.manage"
    );
    for (const path of [
      "/organisations/",
      "/organisations/new",
      "/organisations/org_1",
      "/organisations/org_1/members",
    ]) {
      expect(accessForPath(path)).toBe("superuser");
      expect(canOpen(reader, accessForPath(path))).toBe(false);
    }
  });

  it("unrelated holder is refused", () => {
    const staff = holder("app.barrels-admin.access", "user.read.all");
    expect(canOpen(staff, accessForPath("/organisations"))).toBe(false);
  });

  it("maps sections and their sub-pages to one key", () => {
    expect(accessForPath("/audit")).toBe("audit.entries.read");
    expect(accessForPath("/invoices/42")).toBe("billing.manage");
    expect(accessForPath("/bookings/listings")).toBe(
      "bookings.listing.approve"
    );
  });

  it("keeps the access reviews page superuser-only", () => {
    expect(accessForPath("/access-reviews")).toBe("superuser");
    expect(canOpen(holder("auth.access_reviews.decide"), "superuser")).toBe(
      false
    );
  });

  it("leaves the overview open and does not match prefix lookalikes", () => {
    expect(accessForPath("/")).toBe("any");
    expect(accessForPath("/invoices-old")).toBe("any");
    expect(accessForPath("/organisations-old")).toBe("any");
  });
});

describe("canOpen", () => {
  it("opens everything for a superuser", () => {
    expect(canOpen({ isSuperuser: true, keys: [] }, "superuser")).toBe(true);
  });

  it("opens a keyed section only for a holder of that key", () => {
    expect(canOpen(holder("audit.entries.read"), "audit.entries.read")).toBe(
      true
    );
    expect(canOpen(holder("user.read.all"), "audit.entries.read")).toBe(false);
  });

  it("keeps superuser-only sections closed to holders", () => {
    expect(canOpen(holder("app.barrels-admin.access"), "superuser")).toBe(
      false
    );
  });
});
