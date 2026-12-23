import { describe, expect, it } from "vitest";
import { sectionHeadings, slugify } from "@/lib/headings";
import { newestNewsFirst } from "@/lib/news";
import { isCurrentSection, telHref } from "@/lib/site";
import { sitemapEntries } from "@/lib/sitemap";

describe("telHref", () => {
  it("keeps only the digits a phone dials", () => {
    expect(telHref("+1 (473) 444-4555")).toBe("tel:+14734444555");
  });
});

describe("isCurrentSection", () => {
  it("matches the page and the pages under it, not a longer name", () => {
    expect(isCurrentSection("/news", "/news")).toBe(true);
    expect(isCurrentSection("/news/an-article", "/news")).toBe(true);
    expect(isCurrentSection("/newsletter", "/news")).toBe(false);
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
      [{ slug: "a-project" }],
      [{ slug: "dated", publishedAt: "2025-02-14" }, { slug: "undated" }]
    );
    const urls = entries.map((entry) => entry.url);
    expect(urls).toContain("https://example.test/");
    expect(urls).toContain("https://example.test/tenders");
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
