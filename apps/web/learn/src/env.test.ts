import { describe, expect, it } from "vitest";
import { parseEnv, signInUrl } from "@/env";

describe("learn env", () => {
  it("defaults to the production origins", () => {
    expect(parseEnv({})).toEqual({
      AUTH_APP_URL: "https://auth.barrels.gd",
      LEARN_SITE_URL: "https://learn.barrels.gd",
    });
  });

  it("falls back when a value is not a URL", () => {
    expect(parseEnv({ LEARN_SITE_URL: "not a url" }).LEARN_SITE_URL).toBe(
      "https://learn.barrels.gd"
    );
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
