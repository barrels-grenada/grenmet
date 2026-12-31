import { describe, expect, it } from "vitest";
import type { StaffNavItem } from "./staff-nav";
import { isStaffNavItemActive } from "./staff-nav";

const item = (over: Partial<StaffNavItem> = {}): StaffNavItem => ({
  id: "x",
  title: "X",
  href: "/cap",
  ...over,
});

describe("isStaffNavItemActive", () => {
  it("matches its own path and anything beneath it", () => {
    expect(isStaffNavItemActive(item(), "/cap")).toBe(true);
    expect(isStaffNavItemActive(item(), "/cap/drafts/12")).toBe(true);
  });

  it("does not match a sibling that only shares the prefix", () => {
    expect(isStaffNavItemActive(item(), "/capital")).toBe(false);
    expect(isStaffNavItemActive(item(), "/")).toBe(false);
  });

  it("an exact item matches only its own path", () => {
    const home = item({ href: "/", exact: true });
    expect(isStaffNavItemActive(home, "/")).toBe(true);
    expect(isStaffNavItemActive(home, "/cap")).toBe(false);
    const cap = item({ exact: true });
    expect(isStaffNavItemActive(cap, "/cap/drafts")).toBe(false);
  });
});
