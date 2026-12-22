import { describe, expect, it } from "vitest";
import { LINKABLE_PAGES, linkablePage } from "./linkable-pages";
import { NAV_SECTIONS, plannedPaths } from "./nav-sections";

describe("LINKABLE_PAGES", () => {
  it("lists every path once", () => {
    const paths = LINKABLE_PAGES.map((p) => p.path);
    expect(new Set(paths).size).toBe(paths.length);
  });

  it("gives every page a path, title, section and group", () => {
    for (const page of LINKABLE_PAGES) {
      expect(page.path.startsWith("/")).toBe(true);
      expect(page.title.trim()).not.toBe("");
      expect(page.section.trim()).not.toBe("");
      expect(page.group.trim()).not.toBe("");
    }
  });

  it("includes each section home", () => {
    for (const section of NAV_SECTIONS) {
      expect(linkablePage(section.href)?.group).toBe("Section home");
    }
  });

  it("leaves out pages that are planned", () => {
    for (const path of plannedPaths()) {
      expect(linkablePage(path)).toBeUndefined();
    }
  });
});

describe("linkablePage", () => {
  it("finds a built page by its exact path", () => {
    expect(linkablePage("/alerts")?.section).toBe("Alerts");
  });

  it("is undefined for unknown, empty and look-alike paths", () => {
    expect(linkablePage("/not-a-page")).toBeUndefined();
    expect(linkablePage("")).toBeUndefined();
    expect(linkablePage("/alerts/")).toBeUndefined();
    expect(linkablePage("/ALERTS")).toBeUndefined();
    expect(linkablePage("constructor")).toBeUndefined();
  });
});
