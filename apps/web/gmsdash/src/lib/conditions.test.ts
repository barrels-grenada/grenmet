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
    expect(ceilingText(1500)).toBe("1,500 ft");
    expect(ceilingText(null)).toBe("No ceiling");
  });

  it("describes flight categories and flags only IFR and LIFR", () => {
    expect(categoryText("VFR")).toBe("Visual conditions");
    expect(categoryText(null)).toBeUndefined();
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
