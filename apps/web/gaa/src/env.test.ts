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
    for (const value of [undefined, "", "false", "1", "yes", "TRUE"]) {
      expect(parseEnv({ [name]: value })[name]).toBe(false);
    }
  });
});
