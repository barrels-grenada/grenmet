import { describe, expect, it } from "vitest";
import { buildLlmsText } from "./llms-txt";
import { buildSitemap } from "./sitemap";

const SITE = "https://docs.weather.gd";
const pages = [
  { path: "index", title: "Hurricane plan", description: "Start here." },
  {
    path: "during-hurricane-storm",
    title: "During a storm",
    description: "Actions while a warning is in force.",
  },
];

describe("docs llms.txt", () => {
  const text = buildLlmsText(SITE, pages);

  it("starts with the llmstxt.org header", () => {
    expect(text.startsWith("# Barrels Documentation\n\n> ")).toBe(true);
  });

  it("links every page the sitemap lists, with its description", () => {
    for (const { url } of buildSitemap(
      SITE,
      pages.map((page) => page.path)
    )) {
      expect(text).toContain(`(${url})`);
    }
    expect(text).toContain(
      "- [During a storm](https://docs.weather.gd/during-hurricane-storm): Actions while a warning is in force."
    );
  });
});
