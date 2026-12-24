import { describe, expect, it } from "vitest";
import {
  ageMinutes,
  ageText,
  categoryText,
  ceilingText,
  gustText,
  needsAttention,
  visibilityText,
  windText,
} from "@/lib/conditions";

describe("conditions", () => {
  it("writes the wind, calm, variable and gusts", () => {
    expect(windText({ direction_deg: 80, speed_kt: 14 })).toBe("E 14 kt");
    expect(windText({ speed_kt: 0 })).toBe("Calm");
    expect(windText({ speed_kt: 4, variable: true })).toBe("Variable 4 kt");
    expect(windText({ speed_kt: 5 })).toBe("5 kt");
    expect(windText(null)).toBe("No value");
    expect(gustText({ gust_kt: 25, speed_kt: 14 })).toBe("Gusts 25 kt");
    expect(gustText({ speed_kt: 14 })).toBeUndefined();
  });

  it("writes visibility and ceiling the way METAR reports them", () => {
    expect(visibilityText(9999)).toBe("10 km or more");
    expect(visibilityText(4000)).toBe("4 km");
    expect(visibilityText(800)).toBe("800 m");
    expect(visibilityText(null)).toBe("No value");
    expect(ceilingText({ ceiling_ft: 1500 })).toBe("1,500 ft");
    expect(ceilingText({ ceiling_ft: null })).toBe("No ceiling");
  });

  it("describes flight categories and flags only IFR and LIFR", () => {
    expect(categoryText("VFR")).toBe("Visual conditions");
    expect(categoryText(null)).toBeUndefined();
    expect(categoryText("IFR", true)).toBe("Instrument conditions or worse");
    expect(categoryText("LIFR", true)).toBe("Low instrument conditions");
    expect(categoryText(null, true)).toBeUndefined();
    expect(needsAttention("IFR")).toBe(true);
    expect(needsAttention("LIFR")).toBe(true);
    expect(needsAttention("MVFR")).toBe(false);
    expect(needsAttention(null)).toBe(false);
  });

  it("measures the age of an observation", () => {
    const now = Date.parse("2026-12-19T14:00:00Z");
    expect(ageMinutes("2026-12-19T13:40:00Z", now)).toBe(20);
    expect(ageMinutes("2026-12-19T14:05:00Z", now)).toBe(0);
    expect(ageMinutes("nonsense", now)).toBeNull();
    expect(ageText(20)).toBe("20 min ago");
    expect(ageText(135)).toBe("2 h 15 min ago");
    expect(ageText(null)).toBeNull();
  });
});

describe("conditions at the edges", () => {
  it("names a wind from due north at both 000 and 360, never dropping it", () => {
    expect(windText({ direction_deg: 0, speed_kt: 12 })).toBe("N 12 kt");
    expect(windText({ direction_deg: 360, speed_kt: 12 })).toBe("N 12 kt");
  });

  it("says calm for zero speed whatever direction or gust comes with it", () => {
    expect(windText({ direction_deg: 0, speed_kt: 0 })).toBe("Calm");
    expect(windText({ speed_kt: 0, variable: true })).toBe("Calm");
    expect(gustText({ gust_kt: null, speed_kt: 0 })).toBeUndefined();
    expect(windText({ direction_deg: 90, gust_kt: 12, speed_kt: 0 })).toBe(
      "Calm"
    );
    expect(gustText({ gust_kt: 12, speed_kt: 0 })).toBe("Gusts 12 kt");
  });

  it("does not give a variable wind a compass point", () => {
    expect(windText({ direction_deg: 90, speed_kt: 3, variable: true })).toBe(
      "Variable 3 kt"
    );
  });

  it.each([
    [0, "0 m"],
    [50, "50 m"],
    [999, "999 m"],
    [1000, "1 km"],
    [1500, "1.5 km"],
    [9000, "9 km"],
    [9999, "10 km or more"],
  ])("writes a visibility of %i m as %s", (metres, text) => {
    expect(visibilityText(metres)).toBe(text);
  });

  it("keeps a zero ceiling as a measurement, not as no ceiling", () => {
    expect(ceilingText({ ceiling_ft: 0 })).toBe("0 ft");
    expect(ceilingText({ ceiling_ft: 100 })).toBe("100 ft");
    expect(ceilingText({})).toBe("No ceiling");
    expect(visibilityText(undefined)).toBe("No value");
  });

  it("never writes a ceiling that was not observed as no ceiling", () => {
    expect(ceilingText({ ceiling_ft: null, ceiling_unknown: true })).toBe(
      "Not known"
    );
    expect(ceilingText({ ceiling_ft: 1000, ceiling_unknown: true })).toBe(
      "1,000 ft or lower"
    );
  });

  it("switches from minutes to hours at exactly one hour", () => {
    expect(ageText(0)).toBe("0 min ago");
    expect(ageText(59)).toBe("59 min ago");
    expect(ageText(60)).toBe("1 h 0 min ago");
    expect(ageText(24 * 60 + 5)).toBe("24 h 5 min ago");
  });

  it("measures an age across new year in Grenada and in UTC", () => {
    // 23:00 on 31 December in Grenada is 03:00 UTC on 1 January.
    expect(
      ageMinutes("2027-01-01T03:00:00Z", Date.parse("2027-01-01T04:30:00Z"))
    ).toBe(90);
    expect(
      ageMinutes("2026-12-31T23:00:00Z", Date.parse("2027-01-01T01:00:00Z"))
    ).toBe(120);
  });
});
