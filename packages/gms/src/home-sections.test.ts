import { describe, expect, it } from "vitest";
import { HOME_SECTIONS } from "./home-sections";

describe("HOME_SECTIONS", () => {
  it("lists each section once, by its key and by its name", () => {
    const keys = HOME_SECTIONS.map(({ value }) => value);
    const labels = HOME_SECTIONS.map(({ label }) => label);
    expect(new Set(keys).size).toBe(keys.length);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it("keeps the keys that the CMS has stored", () => {
    expect(HOME_SECTIONS.map(({ value }) => value)).toEqual([
      "weather-now",
      "desk",
      "stories",
      "questions",
      "discover",
      "reports",
      "explore-today",
      "grenada-in-data",
    ]);
  });
});
