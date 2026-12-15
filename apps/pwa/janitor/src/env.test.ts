import { describe, expect, it } from "vitest";
import { apiOriginOf, authOriginOf, parseEnv } from "@/env";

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

describe("authOriginOf", () => {
  it("defaults to auth.barrels.gd and refuses an unsafe or unreadable value", () => {
    expect(parseEnv({}).AUTH_URL).toBe("https://auth.barrels.gd");
    expect(authOriginOf("http://auth.barrels.gd")).toBe(
      "https://auth.barrels.gd"
    );
    expect(authOriginOf("not a url")).toBe("https://auth.barrels.gd");
  });

  it("accepts the staging address and a local one", () => {
    expect(authOriginOf("https://auth.staging.barrels.gd/x")).toBe(
      "https://auth.staging.barrels.gd"
    );
    expect(authOriginOf("http://localhost:3001")).toBe("http://localhost:3001");
  });
});
