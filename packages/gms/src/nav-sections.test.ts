import { describe, expect, it } from "vitest";
import {
  FOOTER_GROUP,
  groupId,
  isComing,
  isUnfinishedPath,
  NAV_SECTIONS,
  PUBLIC_NAV_SECTIONS,
  plannedPage,
  plannedPaths,
  sectionId,
  sectionLinks,
  visibleNavSections,
} from "./nav-sections";

const QUERY_HASH_OR_SPACE = /[?#\s]/u;
const SECTION_PATH = /^\/[a-z0-9-]*$/u;
const A_YEAR = /\b20\d\d\b/u;
const allLinks = NAV_SECTIONS.flatMap(sectionLinks);

describe("NAV_SECTIONS", () => {
  it("has seven sections with unique labels and hrefs", () => {
    expect(NAV_SECTIONS).toHaveLength(7);
    expect(new Set(NAV_SECTIONS.map((s) => s.label)).size).toBe(7);
    expect(new Set(NAV_SECTIONS.map((s) => s.href)).size).toBe(7);
  });

  it("gives every section, group and link a label and a path starting with /", () => {
    for (const section of NAV_SECTIONS) {
      expect(section.label.trim()).not.toBe("");
      expect(section.blurb.trim()).not.toBe("");
      expect(section.href).toMatch(SECTION_PATH);
      expect(section.groups.length).toBeGreaterThan(0);
      for (const group of section.groups) {
        expect(group.heading.trim()).not.toBe("");
        expect(group.links.length).toBeGreaterThan(0);
        for (const link of group.links) {
          expect(link.name.trim()).not.toBe("");
          expect(link.description.trim()).not.toBe("");
          expect(link.href.startsWith("/")).toBe(true);
          expect(link.href).not.toMatch(QUERY_HASH_OR_SPACE);
        }
      }
    }
  });

  it("has no duplicate paths across the whole menu", () => {
    const seen = new Map<string, number>();
    for (const link of allLinks) {
      seen.set(link.href, (seen.get(link.href) ?? 0) + 1);
    }
    const duplicates = [...seen].filter(([, n]) => n > 1).map(([p]) => p);
    expect(duplicates).toEqual([]);
  });

  it("has unique group ids within a section", () => {
    for (const section of NAV_SECTIONS) {
      const ids = section.groups.map((g) => groupId(section.label, g.heading));
      expect(new Set(ids).size).toBe(ids.length);
    }
  });

  it("points each link feature at a path", () => {
    for (const section of NAV_SECTIONS) {
      if (section.featured.kind === "link") {
        expect(section.featured.href.startsWith("/")).toBe(true);
        expect(section.featured.cta.trim()).not.toBe("");
      }
    }
  });
});

describe("FOOTER_GROUP", () => {
  it("lists privacy, sitemap and disclaimer", () => {
    expect(FOOTER_GROUP.links.map((l) => l.href)).toEqual([
      "/privacy",
      "/sitemap",
      "/disclaimer",
    ]);
  });
});

describe("isComing", () => {
  it("is true for planned or coming links only", () => {
    const base = { name: "n", href: "/n", description: "d" };
    expect(isComing(base)).toBe(false);
    expect(isComing({ ...base, planned: true })).toBe(true);
    expect(isComing({ ...base, coming: true })).toBe(true);
  });
});

describe("visibleNavSections", () => {
  it("hides coming and planned links and drops emptied groups and sections", () => {
    const base = { name: "n", description: "d" };
    const result = visibleNavSections([
      {
        label: "A",
        href: "/a",
        blurb: "b",
        brief: "b",
        featured: { kind: "alerts" },
        groups: [
          {
            heading: "Live",
            links: [
              { ...base, href: "/a/live" },
              { ...base, href: "/a/soon", coming: true },
            ],
          },
          {
            heading: "Later",
            links: [{ ...base, href: "/a/later", planned: true }],
          },
        ],
      },
      {
        label: "B",
        href: "/b",
        blurb: "b",
        brief: "b",
        featured: { kind: "forecast" },
        groups: [
          {
            heading: "Later",
            links: [{ ...base, href: "/b/later", planned: true }],
          },
        ],
      },
    ]);
    expect(result.map((s) => s.label)).toEqual(["A"]);
    expect(result[0]?.groups.map((g) => g.heading)).toEqual(["Live"]);
    expect(result[0]?.groups[0]?.links.map((l) => l.href)).toEqual(["/a/live"]);
  });

  it("leaves the public menu free of coming or planned links", () => {
    for (const section of PUBLIC_NAV_SECTIONS) {
      expect(sectionLinks(section).some(isComing)).toBe(false);
    }
  });
});

describe("unfinished pages", () => {
  const unfinished = allLinks.filter(isComing);

  it("gives every unfinished page a sentence with no date", () => {
    for (const link of unfinished) {
      expect(link.later?.trim(), link.href).toBeTruthy();
      expect(link.later, link.href).not.toMatch(A_YEAR);
    }
  });

  it("knows an unfinished address from a finished one", () => {
    expect(isUnfinishedPath("/weather/radar")).toBe(true);
    expect(isUnfinishedPath("/weather/satellite")).toBe(false);
    expect(isUnfinishedPath("/services/aviation/metar-taf")).toBe(false);
    expect(isUnfinishedPath("/climate/newsletter")).toBe(false);
    expect(isUnfinishedPath("/no-such-page")).toBe(false);
  });
});

describe("planned pages", () => {
  it("plannedPage finds each planned path with its section", () => {
    for (const path of plannedPaths()) {
      const found = plannedPage(path);
      expect(found?.link.planned).toBe(true);
      expect(found?.link.href).toBe(path);
    }
  });

  it("plannedPage is undefined for built or unknown paths", () => {
    expect(plannedPage("/alerts")).toBeUndefined();
    expect(plannedPage("/no-such-page")).toBeUndefined();
  });
});

describe("anchors", () => {
  it("makes stable slugs", () => {
    expect(sectionId("Weather")).toBe("weather");
    expect(sectionId("  Plan & Go! ")).toBe("plan-go");
    expect(groupId("About", "About GMS")).toBe("about--about-gms");
  });
});
