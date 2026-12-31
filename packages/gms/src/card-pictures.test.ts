import { describe, expect, it } from "vitest";
import { CARD_PICTURE_KINDS } from "./card-pictures";

describe("CARD_PICTURE_KINDS", () => {
  it("has unique keys and labels, none empty", () => {
    const keys = CARD_PICTURE_KINDS.map((k) => k.key);
    const labels = CARD_PICTURE_KINDS.map((k) => k.label);
    expect(new Set(keys).size).toBe(keys.length);
    expect(new Set(labels).size).toBe(labels.length);
    for (const kind of CARD_PICTURE_KINDS) {
      expect(kind.key.trim()).not.toBe("");
      expect(kind.label.trim()).not.toBe("");
    }
  });

  it("covers the five homepage cards", () => {
    expect(CARD_PICTURE_KINDS.map((k) => k.key)).toEqual([
      "briefing",
      "marine",
      "outlook",
      "climate",
      "week",
    ]);
  });
});
