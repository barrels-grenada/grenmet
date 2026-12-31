// @vitest-environment node
//
// Node, not jsdom: this walks the app directory on disk to prove every
// navigation link has a route behind it.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { NavSection } from "@/lib/nav-sections";
import {
  FOOTER_GROUP,
  FOOTER_GROUP_SECTION,
  isComing,
  NAV_SECTIONS,
  PUBLIC_NAV_SECTIONS,
  plannedPaths,
  sectionLinks,
  visibleNavSections,
} from "@/lib/nav-sections";
import { APP_DIR, routesOnDisk, serves } from "@/test/routes";

function builtLinks(sections: readonly NavSection[]) {
  return sections.flatMap((section) => [
    section.href,
    ...sectionLinks(section)
      .filter((link) => !link.planned)
      .map((link) => link.href),
  ]);
}

const FULL_NOTICE = /<PlaceholderNotice(?![^>]*\bcompact\b)/u;

/** URL paths of pages that render a full-page (not compact) PlaceholderNotice. */
function placeholderOnlyRoutes(dir: string, segments: string[] = []): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const isGroup = entry.name.startsWith("(") && entry.name.endsWith(")");
    if (entry.isDirectory()) {
      found.push(
        ...placeholderOnlyRoutes(
          path.join(dir, entry.name),
          isGroup ? segments : [...segments, entry.name]
        )
      );
    } else if (entry.name === "page.tsx") {
      const source = readFileSync(path.join(dir, entry.name), "utf8");
      if (FULL_NOTICE.test(source)) {
        found.push(`/${segments.join("/")}`);
      }
    }
  }
  return found;
}

describe("NAV_SECTIONS", () => {
  const routes = [...routesOnDisk(APP_DIR), "/"];

  it.each([...new Set(builtLinks(NAV_SECTIONS))])(
    "%s has a page behind it",
    (href) => {
      expect(routes.some((route) => serves(route, href))).toBe(true);
    }
  );

  // A planned link must not shadow a real page or be swallowed by another
  // dynamic route — otherwise the placeholder would never render.
  it.each(plannedPaths())(
    "planned %s is not served by a real route",
    (href) => {
      expect(routes.filter((route) => serves(route, href))).toEqual([]);
    }
  );

  // The footer's About this site group is not in the menu, but its pages must
  // have a route and appear in the sitemap, which is where breadcrumbs point.
  it.each(FOOTER_GROUP.links.map((link) => link.href))(
    "footer %s has a page behind it",
    (href) => {
      expect(routes.some((route) => serves(route, href))).toBe(true);
    }
  );

  it("lists the footer group in the About section on the sitemap", () => {
    const about = NAV_SECTIONS.find(
      (section) => section.href === FOOTER_GROUP_SECTION
    );
    expect(about).toBeDefined();
    expect(FOOTER_GROUP.links.map((link) => link.href)).toEqual([
      "/privacy",
      "/sitemap",
      "/disclaimer",
    ]);
  });

  it("has no duplicate hrefs across the whole menu", () => {
    const hrefs = NAV_SECTIONS.flatMap((section) =>
      sectionLinks(section).map((link) => link.href)
    );
    const planned = plannedPaths();
    expect(new Set(planned).size).toBe(planned.length);
    expect(hrefs.filter((href) => planned.includes(href))).toEqual(planned);
  });

  it("has no duplicate hrefs within a single group", () => {
    for (const section of NAV_SECTIONS) {
      for (const group of section.groups) {
        const hrefs = group.links.map((link) => link.href);
        expect(new Set(hrefs).size).toBe(hrefs.length);
      }
    }
  });

  it("shows the public menu in the approved short groups", () => {
    const headings = Object.fromEntries(
      PUBLIC_NAV_SECTIONS.map((section) => [
        section.label,
        section.groups.map((group) => group.heading),
      ])
    );
    expect(headings.Weather).toEqual([
      "Forecasts",
      "Right now",
      "Tropical weather",
      "Sun & sky",
    ]);
    expect(headings.Marine).toEqual(["Forecasts", "Safety"]);
    expect(headings.Climate).toEqual([
      "Climate now",
      "Grenada's climate",
      "Data",
    ]);
    expect(headings["Learn & Explore"]).toEqual([
      "News from the desk",
      "Understand the weather",
      "Weather history",
      "Schools & kids",
    ]);
    expect(headings.About).toEqual(["About GMS", "Who we work with", "Help"]);
  });

  it.each(["/services/aviation/metar-taf", "/climate/newsletter"])(
    "keeps %s in the public menu",
    (href) => {
      expect(
        PUBLIC_NAV_SECTIONS.flatMap(sectionLinks).map((link) => link.href)
      ).toContain(href);
    }
  );

  it("gives every link a name and a description", () => {
    for (const section of NAV_SECTIONS) {
      for (const link of sectionLinks(section)) {
        expect(link.name.length).toBeGreaterThan(0);
        expect(link.description.length).toBeGreaterThan(0);
      }
    }
  });

  it("uses the owner's names for the alert products and the climate bulletin", () => {
    const names = (label: string) =>
      sectionLinks(
        NAV_SECTIONS.find((section) => section.label === label) as NavSection
      ).map((link) => [link.name, link.href]);
    // Green-level hazard products are "GMS alerts"; Plan your week sits under Alerts.
    expect(names("Alerts")).toContainEqual([
      "All GMS alerts",
      "/alerts/bulletins",
    ]);
    expect(names("Alerts")).toContainEqual([
      "Plan your week",
      "/plan-your-week",
    ]);
    expect(names("Weather").map(([, href]) => href)).not.toContain(
      "/plan-your-week"
    );
    expect(names("Climate")).toContainEqual([
      "Climate Bulletin",
      "/climate/monthly",
    ]);
    expect(names("Alerts").map(([name]) => name)).not.toContain(
      "All bulletins"
    );
  });

  it("drops the retired alert pages and keeps them out of the menu", () => {
    const hrefs = NAV_SECTIONS.flatMap((section) =>
      sectionLinks(section).map((link) => link.href)
    );
    for (const retired of [
      "/alerts/advisories",
      "/alerts/marine",
      "/alerts/cyclone/archive",
      "/about/services",
    ]) {
      expect(hrefs).not.toContain(retired);
    }
  });

  it("keeps the alert menu in the owner's order", () => {
    const alerts = NAV_SECTIONS.find((section) => section.label === "Alerts");
    expect(alerts?.groups.map((group) => group.heading)).toEqual([
      "In effect",
      "By hazard",
      "How alerts work",
      "Prepare",
      "Get alerts",
    ]);
    expect(alerts?.groups[0]?.links.map((link) => link.href)).toEqual([
      "/alerts",
      "/plan-your-week",
      "/alerts/past",
      "/alerts/bulletins",
    ]);
  });

  it("moves disaster management, construction, education and media to About", () => {
    const groupLinks = (label: string) =>
      NAV_SECTIONS.find((section) => section.label === label)?.groups.flatMap(
        (group) => group.links.map((link) => link.href)
      ) ?? [];
    for (const href of [
      "/about/disaster-management",
      "/about/construction",
      "/about/education",
      "/about/media",
    ]) {
      expect(groupLinks("About")).toContain(href);
      expect(groupLinks("Services")).not.toContain(href);
    }
  });

  it("lists the product archive under Weather, not Climate", () => {
    const weather = NAV_SECTIONS.find((section) => section.label === "Weather");
    const climate = NAV_SECTIONS.find((section) => section.label === "Climate");
    expect(
      sectionLinks(weather as NavSection).map((link) => link.href)
    ).toContain("/weather/archive");
    expect(
      sectionLinks(climate as NavSection).map((link) => link.href)
    ).not.toContain("/climate/archive");
  });

  // Owner decision 9 Dec 2026: unbuilt links stay, labelled "Coming", and none
  // dead-ends. Every link is either a real route or a planned placeholder, and
  // every planned link is labelled Coming.
  it("never dead-ends: each link is a real route or a Coming placeholder", () => {
    for (const section of NAV_SECTIONS) {
      for (const link of sectionLinks(section)) {
        const real = routes.some((route) => serves(route, link.href));
        expect(real || isComing(link)).toBe(true);
        if (link.planned) {
          expect(real).toBe(false);
          expect(isComing(link)).toBe(true);
        }
      }
    }
  });

  // A page whose whole body is the not-yet-available notice (not a compact
  // notice inside an otherwise live page) must carry the Coming label.
  it("labels every placeholder-only page Coming", () => {
    // METAR and TAF shows the notice only while no report is current.
    const placeholderOnly = placeholderOnlyRoutes(APP_DIR).filter(
      (route) => route !== "/services/aviation/metar-taf"
    );
    const unlabelled = NAV_SECTIONS.flatMap((section) =>
      sectionLinks(section).filter(
        (link) =>
          !isComing(link) &&
          placeholderOnly.some((route) => route === link.href)
      )
    ).map((link) => link.href);
    expect(unlabelled).toEqual([]);
  });

  it("marks placeholder-only pages Coming without changing their route", () => {
    const coming = NAV_SECTIONS.flatMap((section) =>
      sectionLinks(section).filter((link) => link.coming)
    );
    expect(coming.length).toBeGreaterThan(40);
    for (const link of coming) {
      expect(link.planned).toBeFalsy();
      expect(isComing(link)).toBe(true);
    }
  });
});

describe("visibleNavSections", () => {
  it("drops every Coming and planned link, and groups and sections left empty", () => {
    const sections: NavSection[] = [
      {
        brief: "Test",
        blurb: "",
        featured: { kind: "alerts" },
        href: "/a",
        label: "A",
        groups: [
          {
            heading: "Real",
            links: [
              { name: "Real", href: "/a/real", description: "" },
              { name: "Soon", href: "/a/soon", description: "", coming: true },
            ],
          },
          {
            heading: "Empty",
            links: [
              { name: "P", href: "/a/p", description: "", planned: true },
            ],
          },
        ],
      },
      {
        brief: "Test",
        blurb: "",
        featured: { kind: "alerts" },
        href: "/b",
        label: "B",
        groups: [
          {
            heading: "Only soon",
            links: [{ name: "S", href: "/b/s", description: "", coming: true }],
          },
        ],
      },
    ];
    const visible = visibleNavSections(sections);
    expect(visible.map((section) => section.label)).toEqual(["A"]);
    expect(visible[0]?.groups.map((group) => group.heading)).toEqual(["Real"]);
    expect(visible[0]?.groups[0]?.links.map((link) => link.name)).toEqual([
      "Real",
    ]);
  });

  it("leaves no Coming link in the public menu and keeps the real pages", () => {
    const links = PUBLIC_NAV_SECTIONS.flatMap(sectionLinks);
    expect(links.filter(isComing)).toEqual([]);
    const hrefs = links.map((link) => link.href);
    for (const href of [
      "/alerts",
      "/weather/5-day",
      "/weather/conditions",
      "/weather/observations",
      "/weather/synopsis",
      "/weather/sun-and-sky",
      "/marine/tides",
      "/marine/small-craft",
      "/climate/monthly",
      "/climate/historical",
    ]) {
      expect(hrefs).toContain(href);
    }
  });
});
