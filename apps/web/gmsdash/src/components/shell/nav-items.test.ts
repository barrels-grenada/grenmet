import { expect, it } from "vitest";
import { isNavItemActive, NAV_GROUPS } from "./nav-items";

const items = NAV_GROUPS.flatMap((group) => group.items);
const find = (id: string) => {
  const item = items.find((candidate) => candidate.id === id);
  if (!item) throw new Error(`no nav item ${id}`);
  return item;
};

it("lists the existing pages with unique ids and absolute hrefs", () => {
  expect(items.map((item) => item.href)).toEqual([
    "/",
    "/aviation",
    "/meteogram",
    "/access",
  ]);
  expect(new Set(items.map((item) => item.id)).size).toBe(items.length);
  expect(items.every((item) => item.href.startsWith("/"))).toBe(true);
});

it("marks Overview active only on the home page", () => {
  expect(isNavItemActive(find("overview"), "/")).toBe(true);
  expect(isNavItemActive(find("overview"), "/meteogram")).toBe(false);
});

it("marks a page active on itself and below it, not on a lookalike", () => {
  expect(isNavItemActive(find("meteogram"), "/meteogram")).toBe(true);
  expect(isNavItemActive(find("meteogram"), "/meteogram/x")).toBe(true);
  expect(isNavItemActive(find("meteogram"), "/meteograms")).toBe(false);
});
