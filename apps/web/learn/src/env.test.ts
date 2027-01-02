import { describe, expect, it } from "vitest";
import { pageExtensions, parseEnv, signInUrl } from "@/env";

describe("learn env", () => {
  it("defaults to the production origins", () => {
    expect(parseEnv({})).toEqual({
      ACCOUNT_APP_URL: "https://account.barrels.gd",
      AUTH_APP_URL: "https://auth.barrels.gd",
      LEARN_SITE_URL: "https://learn.barrels.gd",
      SHOW_ISLAND: false,
    });
  });

  it("falls back when a value is not a web address", () => {
    for (const value of ["not a url", "learn.barrels.gd:443", "ftp://x.gd"]) {
      expect(parseEnv({ LEARN_SITE_URL: value }).LEARN_SITE_URL, value).toBe(
        "https://learn.barrels.gd"
      );
    }
  });

  it("keeps the 3D game off live and off by default", () => {
    for (const source of [
      {},
      { CF_PAGES_BRANCH: "main", NODE_ENV: "production" },
      { CF_PAGES_BRANCH: "main", LEARN_SHOW_ISLAND: "yes" },
      { CF_PAGES_BRANCH: "main", NODE_ENV: "development" },
    ]) {
      expect(parseEnv(source).SHOW_ISLAND, JSON.stringify(source)).toBe(false);
    }
    expect(pageExtensions(false)).not.toContain("island.tsx");
  });

  it("shows the 3D game on staging, in development and when switched on", () => {
    for (const source of [
      { CF_PAGES_BRANCH: "staging" },
      { NODE_ENV: "development" },
      { CF_PAGES_BRANCH: "main", LEARN_SHOW_ISLAND: "true" },
    ]) {
      expect(parseEnv(source).SHOW_ISLAND, JSON.stringify(source)).toBe(true);
    }
    expect(pageExtensions(true)).toContain("island.tsx");
  });

  it("builds the shared sign-in link with a return address", () => {
    const url = new URL(
      signInUrl(
        parseEnv({
          LEARN_SITE_URL: "https://learn.staging.barrels.gd",
          NEXT_PUBLIC_AUTH_APP_URL: "https://auth.staging.barrels.gd",
        }),
        "/math-lab/sets"
      )
    );
    expect(url.origin).toBe("https://auth.staging.barrels.gd");
    expect(url.searchParams.get("app")).toBe("learn");
    expect(url.searchParams.get("returnTo")).toBe(
      "https://learn.staging.barrels.gd/math-lab/sets"
    );
  });
});
