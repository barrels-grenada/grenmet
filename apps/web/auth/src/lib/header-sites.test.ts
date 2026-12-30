import { beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({ AUTH_APP_URL: "", NODE_ENV: "production" }));
vi.mock("./env", () => ({ env }));

import { headerSiteOrigins, isHeaderSite } from "./header-sites";

beforeEach(() => {
  env.NODE_ENV = "production";
  env.AUTH_APP_URL = "https://auth.barrels.gd";
});

describe("the sites that may read who is signed in", () => {
  it("names the live homepage, Games and Learn, and nothing else", () => {
    expect(headerSiteOrigins()).toEqual([
      "https://barrels.gd",
      "https://www.barrels.gd",
      "https://games.barrels.gd",
      "https://learn.barrels.gd",
    ]);
  });

  it("names only staging sites on staging", () => {
    env.AUTH_APP_URL = "https://auth.staging.barrels.gd";
    expect(headerSiteOrigins()).toEqual([
      "https://barrels.staging.barrels.gd",
      "https://games.staging.barrels.gd",
      "https://learn.staging.barrels.gd",
    ]);
    expect(isHeaderSite("https://barrels.gd")).toBe(false);
  });

  it.each([
    null,
    "null",
    "",
    "http://barrels.gd",
    "https://barrels.gd:8443",
    "https://barrels.gd.evil.example",
    "https://evilbarrels.gd",
    "https://events.barrels.gd",
    "https://x.games.barrels.gd",
    "https://barrels.staging.barrels.gd",
    "https://auth.barrels.gd:3000",
  ])("refuses %s", (origin) => {
    expect(isHeaderSite(origin)).toBe(false);
  });

  it("allows another port of the same machine in development only", () => {
    env.AUTH_APP_URL = "http://localhost:3000";
    expect(isHeaderSite("http://localhost:3045")).toBe(false);
    env.NODE_ENV = "development";
    expect(isHeaderSite("http://localhost:3045")).toBe(true);
    expect(isHeaderSite("http://elsewhere:3045")).toBe(false);
  });
});
