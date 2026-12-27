import { describe, expect, it } from "vitest";
import { parseEnv } from "@/env";

describe("GAA_SITE_URL", () => {
  it("defaults to the production origin", () => {
    expect(parseEnv({}).GAA_SITE_URL).toBe("https://gaa.barrels.gd");
  });

  it("keeps only the origin of a configured URL", () => {
    expect(
      parseEnv({ GAA_SITE_URL: " http://localhost:3060/path " }).GAA_SITE_URL
    ).toBe("http://localhost:3060");
  });

  it.each(["not a url", "localhost:3060", "ftp://example.test", "data:,x"])(
    "falls back on %s",
    (value) => {
      expect(parseEnv({ GAA_SITE_URL: value }).GAA_SITE_URL).toBe(
        "https://gaa.barrels.gd"
      );
    }
  );
});

describe.each([
  "GAA_LAUNCHED",
  "GAA_SHOW_CAREERS",
  "GAA_SHOW_NEWS",
  "GAA_SHOW_TENDERS",
] as const)("%s", (name) => {
  it("is on only for the word true", () => {
    expect(parseEnv({ [name]: "true" })[name]).toBe(true);
    for (const value of [
      undefined,
      "",
      "false",
      "1",
      "TRUE",
      " true ",
      "true\n",
    ]) {
      expect(parseEnv({ [name]: value })[name]).toBe(false);
    }
  });
});

describe("GAA_LAUNCHED on Cloudflare Pages", () => {
  it("counts on the main branch only", () => {
    const launched = (CF_PAGES_BRANCH: string) =>
      parseEnv({ CF_PAGES_BRANCH, GAA_LAUNCHED: "true" }).GAA_LAUNCHED;
    expect(launched("main")).toBe(true);
    expect(launched("staging")).toBe(false);
    expect(launched("pr-1")).toBe(false);
  });
});

describe("IS_DRAFT_SITE", () => {
  it("is on for staging and off for the live site and other builds", () => {
    const draft = (CF_PAGES_BRANCH?: string) =>
      parseEnv({ CF_PAGES_BRANCH }).IS_DRAFT_SITE;
    expect(draft("staging")).toBe(true);
    expect(draft("main")).toBe(false);
    expect(draft()).toBe(false);
  });
});
