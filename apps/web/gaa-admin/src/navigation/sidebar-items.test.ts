import { describe, expect, it } from "vitest";
import {
  allSidebarItems,
  HIDDEN_SIDEBAR_ITEM_IDS,
  MENU_SWITCHES,
  NO_MENU_RIGHTS,
  offNavSearchEntries,
  sidebarFor,
  sidebarItems,
  visibleSidebarGroups,
} from "./sidebar-items";

const NONE: ReadonlySet<string> = new Set();

const ids = (groups: typeof sidebarItems) =>
  groups.flatMap((group) => group.items.map((item) => item.id));

describe("sidebar visibility", () => {
  it("hides the non-GMS items from the sidebar", () => {
    const shown = ids(sidebarItems);
    for (const id of [
      "hr",
      "bus",
      "janitor",
      "stores",
      "it-tickets",
      "resources",
    ]) {
      expect(shown).not.toContain(id);
    }
  });

  it("lists the supervisor's Problems page under Janitor (#2893)", () => {
    const janitor = allSidebarItems
      .flatMap((group) => group.items)
      .find((item) => item.id === "janitor");
    expect(janitor?.subItems?.map((item) => item.url)).toEqual([
      "/janitor",
      "/janitor/problems",
      "/janitor/areas",
      "/janitor/shifts",
      "/janitor/staff",
      "/janitor/setup",
    ]);
  });

  it("brings Janitor back for people with the janitor rights only", () => {
    const janitorOf = (groups: typeof sidebarItems) =>
      groups
        .flatMap((group) => group.items)
        .find((item) => item.id === "janitor")
        ?.subItems?.map((item) => item.title);

    expect(janitorOf(sidebarFor(NO_MENU_RIGHTS, NONE))).toBeUndefined();
    expect(
      janitorOf(
        sidebarFor(
          { ...NO_MENU_RIGHTS, janitor: true, janitorProblems: true },
          NONE
        )
      )
    ).toEqual(["Today", "Problems", "Areas", "Shifts", "Staff", "Setup"]);
    // Reports are for supervisors; a viewer gets no way into a closed page.
    expect(
      janitorOf(sidebarFor({ ...NO_MENU_RIGHTS, janitor: true }, NONE))
    ).toEqual(["Today", "Areas", "Shifts", "Staff", "Setup"]);
  });

  it("brings back nothing else with it", () => {
    const shown = ids(
      sidebarFor(
        { ...NO_MENU_RIGHTS, janitor: true, janitorProblems: true },
        NONE
      )
    );
    expect(shown.filter((id) => !ids(sidebarItems).includes(id))).toEqual([
      "janitor",
    ]);
  });

  it("keeps the GMS items", () => {
    const shown = ids(sidebarItems);
    for (const id of [
      "home",
      "eregister",
      "wxwatch",
      "forecasts",
      "climate-data",
      "quality-metrics",
      "forecast-verification",
      "quality-limits",
    ]) {
      expect(shown).toContain(id);
    }
  });

  it("opens the documentation in a new tab, last under Services", () => {
    const services = sidebarItems.find((group) => group.label === "Services");
    expect(services?.items.at(-1)).toMatchObject({
      newTab: true,
      title: "Documentation",
      url: "/docs",
    });
  });

  it("leaves the shift handover out while its switch is off", () => {
    expect(ids(sidebarFor(NO_MENU_RIGHTS, NONE))).not.toContain(
      "shift-handover"
    );
  });

  it("starts with the daily pages, and reaches staff accounts by search", () => {
    const all = sidebarFor(NO_MENU_RIGHTS, new Set(MENU_SWITCHES));
    expect(all[0]?.items.map((item) => item.title)).toEqual([
      "Home",
      "Shift handover",
      "Human Resources",
      "Calendar",
    ]);
    expect(offNavSearchEntries).toContainEqual(
      expect.objectContaining({ label: "Staff accounts", url: "/users" })
    );
  });

  it("lists the products in order, with one TAF entry", () => {
    const products = sidebarItems.find((group) => group.label === "Products");
    expect(products?.items.map((item) => item.title)).toEqual([
      "wxRegister",
      "WxWatch",
      "Forecasts",
      "TAF",
      "Aviation warnings",
      "Alerts",
      "NHC Products",
      "Climate & Data",
    ]);
    expect(products?.items.find((item) => item.id === "taf")).toMatchObject({
      url: "/wxproducts/taf",
      activePrefixes: ["/wxproducts/aviation"],
    });
  });

  it("keeps the pages that left the menu findable in search", () => {
    expect(offNavSearchEntries.map((entry) => entry.url)).toEqual(
      expect.arrayContaining(["/wxproducts/climate", "/wxproducts/aviation"])
    );
  });

  it("keeps Organisation settings out of the menu and findable in search", () => {
    expect(ids(allSidebarItems)).not.toContain("organisation-settings");
    expect(offNavSearchEntries).toContainEqual(
      expect.objectContaining({
        label: "Organisation settings",
        url: "/roles",
      })
    );
  });

  it("has no CAP entries: warnings are issued in the CAP desk (#2277)", () => {
    const urls = sidebarItems.flatMap((group) =>
      group.items.flatMap((item) => [
        ...(item.url === undefined ? [] : [item.url]),
        ...(item.subItems ?? []).map((sub) => sub.url),
      ])
    );
    expect(urls.filter((url) => url.startsWith("/cap"))).toEqual([]);
    expect(ids(allSidebarItems).filter((id) => id.startsWith("cap-"))).toEqual(
      []
    );
  });

  it("drops a group left empty and keeps the hidden items defined", () => {
    expect(sidebarItems.some((group) => group.label === "Operations")).toBe(
      false
    );
    expect(ids(allSidebarItems)).toEqual(
      expect.arrayContaining([...HIDDEN_SIDEBAR_ITEM_IDS])
    );
  });

  it("shows everything when nothing is hidden", () => {
    expect(visibleSidebarGroups(allSidebarItems, new Set())).toEqual(
      allSidebarItems
    );
  });
});
