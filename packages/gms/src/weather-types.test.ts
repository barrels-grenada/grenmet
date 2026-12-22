import { describe, expect, it } from "vitest";
import {
  formatWeather,
  isValidWeather,
  LEGACY_WEATHER_TYPES,
  parseWeather,
  WEATHER_COVERAGE,
  WEATHER_PHENOMENA,
  weatherCodes,
  weatherPhenomenon,
  weatherSentence,
} from "./weather-types";

describe("WEATHER_PHENOMENA", () => {
  it("has unique ids and non-empty labels, phrases and codes", () => {
    const ids = WEATHER_PHENOMENA.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const p of WEATHER_PHENOMENA) {
      expect(p.label.trim()).not.toBe("");
      expect(p.phrase.trim()).not.toBe("");
      expect(p.ww.length).toBeGreaterThan(0);
      expect(p.metar.length).toBeGreaterThan(0);
    }
  });

  it("only allows coverage words that exist", () => {
    for (const p of WEATHER_PHENOMENA) {
      for (const word of p.coverage) {
        expect(Object.keys(WEATHER_COVERAGE)).toContain(word);
      }
    }
  });

  it("keeps SYNOP ww codes inside the 0 to 99 table", () => {
    for (const p of WEATHER_PHENOMENA) {
      for (const code of p.ww) {
        expect(Number.isInteger(code)).toBe(true);
        expect(code).toBeGreaterThanOrEqual(0);
        expect(code).toBeLessThanOrEqual(99);
      }
    }
  });

  it("maps every legacy label to a listed phenomenon", () => {
    for (const id of Object.values(LEGACY_WEATHER_TYPES)) {
      expect(weatherPhenomenon(id)).toBeDefined();
    }
  });
});

describe("parseWeather", () => {
  it("reads ids with and without coverage", () => {
    expect(parseWeather("showers-light:scattered,haze")).toEqual([
      { id: "haze" },
      { id: "showers-light", coverage: "scattered" },
    ]);
  });

  it("returns items in list order, not stored order", () => {
    const ids = parseWeather("thunderstorms,fair").map((i) => i.id);
    expect(ids).toEqual(["fair", "thunderstorms"]);
  });

  it("drops unknown ids, repeats and coverage the phenomenon does not allow", () => {
    expect(parseWeather("nope,haze,haze:scattered")).toEqual([{ id: "haze" }]);
    expect(parseWeather("rain-light:scattered")).toEqual([
      { id: "rain-light" },
    ]);
  });

  it("returns nothing for empty or missing input", () => {
    expect(parseWeather(undefined)).toEqual([]);
    expect(parseWeather("")).toEqual([]);
    expect(parseWeather("   ")).toEqual([]);
  });

  it("reads a legacy label", () => {
    expect(parseWeather("Dust haze")).toEqual([{ id: "saharan-dust" }]);
  });

  // Only the table's own labels are legacy labels; names every object
  // inherits are ordinary unknown input.
  it("does not treat Object.prototype names as legacy labels", () => {
    expect(parseWeather("constructor")).toEqual([]);
    expect(parseWeather("toString")).toEqual([]);
    expect(parseWeather("__proto__")).toEqual([]);
  });
});

describe("formatWeather", () => {
  it("round-trips through parseWeather", () => {
    const stored = "haze,showers-light:scattered";
    expect(formatWeather(parseWeather(stored))).toBe(stored);
  });

  it("is empty for no items", () => {
    expect(formatWeather([])).toBe("");
  });
});

describe("isValidWeather", () => {
  it("accepts empty, legacy and well-formed values", () => {
    expect(isValidWeather("")).toBe(true);
    expect(isValidWeather("  ")).toBe(true);
    expect(isValidWeather("Fog")).toBe(true);
    expect(isValidWeather("haze,showers-light:isolated")).toBe(true);
  });

  it("rejects unknown ids, bad coverage and extra colons", () => {
    expect(isValidWeather("tornado")).toBe(false);
    expect(isValidWeather("haze,tornado")).toBe(false);
    expect(isValidWeather("rain-light:scattered")).toBe(false);
    expect(isValidWeather("showers-light:scattered:extra")).toBe(false);
    expect(isValidWeather("haze,")).toBe(false);
  });

  // Inherited object names are not stored labels.
  it("rejects Object.prototype names", () => {
    expect(isValidWeather("constructor")).toBe(false);
    expect(isValidWeather("toString")).toBe(false);
    expect(isValidWeather("__proto__")).toBe(false);
  });
});

describe("weatherSentence", () => {
  it("writes the public sentence", () => {
    expect(weatherSentence("showers-light:scattered,saharan-dust")).toBe(
      "Saharan dust haze and scattered light showers."
    );
  });

  it("joins three items with commas and a final and", () => {
    expect(weatherSentence("fair,haze,mist")).toBe(
      "Fair weather, haze and mist."
    );
  });

  it("is empty when nothing is recognised", () => {
    expect(weatherSentence(undefined)).toBe("");
    expect(weatherSentence("nope")).toBe("");
  });
});

describe("weatherCodes", () => {
  it("collects sorted unique ww codes and unique METAR codes", () => {
    const codes = weatherCodes("saharan-dust,haze");
    expect(codes.ww).toEqual([5, 6]);
    expect(codes.metar).toEqual(["HZ", "DU"]);
  });

  it("is empty for empty input", () => {
    expect(weatherCodes(undefined)).toEqual({ ww: [], metar: [] });
  });
});
