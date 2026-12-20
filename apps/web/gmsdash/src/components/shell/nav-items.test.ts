import {
  filterNavigation,
  getActiveIds,
} from "@barrelsgd/admin-kit/lib/navigation";
import { expect, it } from "vitest";
import { NAV_GROUPS } from "./nav-items";

const items = NAV_GROUPS.flatMap((group) => group.items);

it("lists the existing pages with unique ids and absolute urls", () => {
  const urls = items.map((item) => ("url" in item ? item.url : undefined));
  expect(urls).toEqual(["/", "/aviation", "/meteogram", "/access"]);
  expect(new Set(items.map((item) => item.id)).size).toBe(items.length);
});

it("marks Overview current only on the home page", () => {
  expect([...getActiveIds(NAV_GROUPS, "/")]).toEqual(["overview"]);
  expect([...getActiveIds(NAV_GROUPS, "/meteogram")]).toEqual(["meteogram"]);
});

it("marks a page current on itself and below it, not on a lookalike", () => {
  expect([...getActiveIds(NAV_GROUPS, "/meteogram/x")]).toEqual(["meteogram"]);
  expect([...getActiveIds(NAV_GROUPS, "/meteograms")]).toEqual([]);
});

it("is unchanged by filtering: no page checks a permission in the app", () => {
  expect(filterNavigation(NAV_GROUPS, () => true)).toEqual(NAV_GROUPS);
});
