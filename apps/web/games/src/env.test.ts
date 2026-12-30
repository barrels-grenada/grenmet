import { describe, expect, it } from "vitest";
import { parseEnv, signInUrl } from "@/env";

describe("games env", () => {
  it("defaults to the production origins", () => {
    expect(parseEnv({})).toEqual({
      ACCOUNT_APP_URL: "https://account.barrels.gd",
      AUTH_APP_URL: "https://auth.barrels.gd",
      GAMES_SITE_URL: "https://games.barrels.gd",
    });
  });

  it("falls back when a value is not a URL", () => {
    expect(parseEnv({ GAMES_SITE_URL: "not a url" }).GAMES_SITE_URL).toBe(
      "https://games.barrels.gd"
    );
  });

  it("builds the shared sign-in link with a return address", () => {
    const url = new URL(
      signInUrl(
        parseEnv({
          GAMES_SITE_URL: "https://games.staging.barrels.gd",
          NEXT_PUBLIC_AUTH_APP_URL: "https://auth.staging.barrels.gd",
        }),
        "/bingo/control"
      )
    );
    expect(url.origin).toBe("https://auth.staging.barrels.gd");
    expect(url.searchParams.get("app")).toBe("games");
    expect(url.searchParams.get("returnTo")).toBe(
      "https://games.staging.barrels.gd/bingo/control"
    );
  });
});
