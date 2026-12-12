import { describe, expect, it } from "vitest";
import { apiOriginOf, parseEnv } from "@/env";

const SITE = "https://janitor.barrels.gd";

describe("parseEnv", () => {
  it("falls back to the app's public address", () => {
    expect(parseEnv({}).SITE_URL).toBe(SITE);
    expect(parseEnv({ SITE_URL: "not a url" }).SITE_URL).toBe(SITE);
  });

  it("keeps the public address fixed whatever the build says", () => {
    expect(parseEnv({ SITE_URL: "https://example.com/path" }).SITE_URL).toBe(
      SITE
    );
  });

  it("is not connected when no API address is set", () => {
    expect(parseEnv({}).API_URL).toBeNull();
  });
});

describe("apiOriginOf", () => {
  it("accepts https, and http on this machine only", () => {
    expect(apiOriginOf("https://api.barrels.gd/v1")).toBe(
      "https://api.barrels.gd"
    );
    expect(apiOriginOf("http://localhost:8000")).toBe("http://localhost:8000");
    expect(apiOriginOf("http://api.barrels.gd")).toBeNull();
  });

  it("refuses empty and unreadable values", () => {
    expect(apiOriginOf("  ")).toBeNull();
    expect(apiOriginOf(undefined)).toBeNull();
    expect(apiOriginOf("api barrels")).toBeNull();
  });
});
