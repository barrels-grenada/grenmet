import { describe, expect, it } from "vitest";
import { parseEnv } from "@/env";

describe("parseEnv", () => {
  it("defaults to the production origin", () => {
    expect(parseEnv({}).GAA_SITE_URL).toBe("https://gaa.barrels.gd");
  });

  it("keeps only the origin of a configured URL", () => {
    expect(
      parseEnv({ GAA_SITE_URL: " http://localhost:3060/path " }).GAA_SITE_URL
    ).toBe("http://localhost:3060");
  });

  it("falls back on an invalid URL", () => {
    expect(parseEnv({ GAA_SITE_URL: "not a url" }).GAA_SITE_URL).toBe(
      "https://gaa.barrels.gd"
    );
  });
});
