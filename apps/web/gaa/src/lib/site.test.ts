import { describe, expect, it } from "vitest";
import { parseEnv } from "@/env";
import { sectionHeadings, slugify } from "@/lib/headings";
import { newestNewsFirst } from "@/lib/news";
import { currentMark, shownSections, siteSections } from "@/lib/sections";
import { telHref } from "@/lib/site";
import { sitemapEntries } from "@/lib/sitemap";

describe("telHref", () => {
  it("keeps only the digits a phone dials", () => {
    expect(telHref("+1 (473) 444-4555")).toBe("tel:+14734444555");
  });
});

describe("currentMark", () => {
  it("tells the page itself from a page under it", () => {
    expect(currentMark("/news", "/news")).toBe("page");
    expect(currentMark("/news/an-article", "/news")).toBe("true");
    expect(currentMark("/newsletter", "/news")).toBeUndefined();
  });
});

describe("siteSections", () => {
  const addresses = (source: Record<string, string>, articles = 1) =>
    siteSections(shownSections(parseEnv(source), articles)).map(
      (section) => section.href
    );

  it("leaves careers, news and tenders out until each is switched on", () => {
    expect(addresses({})).not.toContain("/careers");
    expect(addresses({})).not.toContain("/news");
    expect(addresses({})).not.toContain("/tenders");
    expect(addresses({ GAA_SHOW_CAREERS: "true" })).toContain("/careers");
    expect(addresses({ GAA_SHOW_CAREERS: "true" })).not.toContain("/tenders");
    expect(addresses({ GAA_SHOW_NEWS: "true" })).toContain("/news");
    expect(addresses({ GAA_SHOW_TENDERS: "true" })).toContain("/tenders");
  });

  it("leaves news out while there is no article, also when it is switched on", () => {
    expect(addresses({ GAA_SHOW_NEWS: "true" }, 0)).not.toContain("/news");
  });
});

describe("sectionHeadings", () => {
  it("lists the second-level headings with their link ids", () => {
    expect(
      sectionHeadings("## What we do\n\nText\n\n### Not this\n\n## Mission\n")
    ).toEqual([
      { id: "what-we-do", text: "What we do" },
      { id: "mission", text: "Mission" },
    ]);
  });

  it("makes an id without marks at the ends", () => {
    expect(slugify("Mission & vision?")).toBe("mission-vision");
  });
});

describe("newestNewsFirst", () => {
  it("puts articles without a known date last", () => {
    const sorted = newestNewsFirst([
      { title: "Undated" },
      { title: "Old", publishedAt: "2024-01-01" },
      { title: "New", publishedAt: "2025-01-01" },
    ]);
    expect(sorted.map((article) => article.title)).toEqual([
      "New",
      "Old",
      "Undated",
    ]);
  });
});

describe("sitemapEntries", () => {
  it("lists the sections, projects and articles, with a date only when known", () => {
    const entries = sitemapEntries(
      "https://example.test",
      siteSections(shownSections(parseEnv({}), 0)),
      [{ slug: "a-project" }],
      [{ slug: "dated", publishedAt: "2025-02-14" }, { slug: "undated" }]
    );
    const urls = entries.map((entry) => entry.url);
    expect(urls).toContain("https://example.test/");
    expect(urls).toContain("https://example.test/about");
    expect(urls).toContain("https://example.test/projects/a-project");
    expect(new Set(urls).size).toBe(urls.length);
    expect(entries.find((e) => e.url.endsWith("/dated"))?.lastModified).toBe(
      "2025-02-14"
    );
    expect(
      entries.find((e) => e.url.endsWith("/undated"))?.lastModified
    ).toBeUndefined();
  });
});
