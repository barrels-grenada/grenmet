import { describe, expect, it } from "vitest";
import { buildLlmsText } from "./llms-txt";
import { buildSitemap } from "./sitemap";

const SITE = "https://signal.barrels.gd";
const article = {
  slug: "saharan-dust",
  section: "weather-ready",
  title: "Saharan dust this week",
  dek: "Hazy skies until Friday.",
  publishedAt: "2026-06-13",
};
const brief = {
  date: "2026-11-28",
  title: "Saturday edition",
  dek: "Five things.",
};
const collection = {
  slug: "october-in-grenada",
  title: "October in Grenada",
  description: "Cinema and music.",
};

describe("signal llms.txt", () => {
  const text = buildLlmsText(SITE, {
    articles: [article],
    briefs: [brief],
    collections: [collection],
  });

  it("starts with the llmstxt.org header", () => {
    expect(text.startsWith("# Grenada Signal\n\n> ")).toBe(true);
  });

  it("says that this is an old preview, not current news", () => {
    expect(text).toContain(
      "This is a preview from October 2026, not current news."
    );
  });

  it("links every page the sitemap lists except the home and search pages", () => {
    const sitemap = buildSitemap(SITE, {
      articles: [article],
      briefDates: [brief.date],
      collectionSlugs: [collection.slug],
    });
    for (const { url } of sitemap) {
      if (url !== `${SITE}/` && url !== `${SITE}/search`) {
        expect(text).toContain(`(${url})`);
      }
    }
  });

  it("gives an article its date and dek", () => {
    expect(text).toContain(
      "- [Saharan dust this week](https://signal.barrels.gd/weather-ready/saharan-dust): 2026-06-13. Hazy skies until Friday."
    );
  });

  it("labels sample stories and editorial previews as the reader page does", () => {
    const labelled = buildLlmsText(SITE, {
      articles: [
        { ...article, reviewStatus: "sample" },
        { ...article, slug: "preview", reviewStatus: "editorial-preview" },
      ],
      briefs: [{ ...brief, reviewStatus: "sample" }],
      collections: [],
    });
    expect(labelled).toContain(
      "2026-06-13. Sample story (demonstration content). Hazy skies"
    );
    expect(labelled).toContain("2026-06-13. Editorial preview. Hazy skies");
    expect(labelled).toContain(
      "2026-11-28. Sample story (demonstration content). Five things."
    );
  });

  it("never links the newsletter status page", () => {
    expect(text).not.toContain("subscribe/status");
  });
});
