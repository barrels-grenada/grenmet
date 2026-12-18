import { describe, expect, it } from "vitest";
import { isSameOrigin } from "./request-guards";

describe("isSameOrigin", () => {
  const host = "ops.barrels.gd";

  it("accepts this host's own origin", () => {
    expect(
      isSameOrigin(new Headers({ host, origin: "https://ops.barrels.gd" }))
    ).toBe(true);
  });

  it("refuses another barrels.gd host, a missing Origin and a lookalike", () => {
    for (const origin of [
      "https://cap.barrels.gd",
      "https://ops.barrels.gd.evil.example",
    ]) {
      expect(isSameOrigin(new Headers({ host, origin }))).toBe(false);
    }
    expect(isSameOrigin(new Headers({ host }))).toBe(false);
  });
});
