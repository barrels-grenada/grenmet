import { describe, expect, it } from "vitest";
import { isAcceptableAppUrl } from "./app-url";

describe("isAcceptableAppUrl", () => {
  it("accepts anything outside production", () => {
    expect(
      isAcceptableAppUrl("http://localhost:3018", "development", undefined)
    ).toBe(true);
    expect(isAcceptableAppUrl("http://localhost:3018", "test", undefined)).toBe(
      true
    );
  });

  it("accepts a real https origin in production", () => {
    expect(
      isAcceptableAppUrl("https://account.barrels.gd", "production", undefined)
    ).toBe(true);
  });

  it("rejects the localhost default, http and bad URLs in production", () => {
    expect(
      isAcceptableAppUrl("http://localhost:3018", "production", undefined)
    ).toBe(false);
    expect(
      isAcceptableAppUrl("https://localhost:3018", "production", undefined)
    ).toBe(false);
    expect(
      isAcceptableAppUrl("https://127.0.0.1", "production", undefined)
    ).toBe(false);
    expect(
      isAcceptableAppUrl("http://account.barrels.gd", "production", undefined)
    ).toBe(false);
    expect(isAcceptableAppUrl("nonsense", "production", undefined)).toBe(false);
  });

  it("does not fail the production build step", () => {
    expect(
      isAcceptableAppUrl(
        "http://localhost:3018",
        "production",
        "phase-production-build"
      )
    ).toBe(true);
  });
});
