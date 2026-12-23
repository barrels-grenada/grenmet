import { describe, expect, it } from "vitest";
import type { WarningLevel, WarningSeverity } from "./warning-levels";
import {
  leadingInfo,
  severityLevel,
  WARNING_LEVEL_COLOUR_NAME,
  WARNING_LEVEL_GUIDANCE,
  WARNING_LEVEL_LABEL,
  WARNING_LEVEL_MAP_FILL,
  WARNING_LEVEL_SURFACE,
  WARNING_LEVEL_SWATCH,
  WARNING_SEVERITY_RANK,
  warningLevelHeading,
} from "./warning-levels";

const LEVELS = Object.keys(WARNING_LEVEL_LABEL) as WarningLevel[];

describe("severityLevel (CAP severity to the issued colour)", () => {
  it.each([
    ["Extreme", "take-action", "Red"],
    ["Severe", "be-prepared", "Orange"],
    ["Moderate", "be-aware", "Yellow"],
    ["Minor", "green", "Green"],
  ] as const)("%s is shown as %s (%s)", (severity, level, colour) => {
    expect(severityLevel(severity)).toBe(level);
    expect(WARNING_LEVEL_COLOUR_NAME[level]).toBe(colour);
  });

  it("claims no colour for Unknown", () => {
    expect(severityLevel("Unknown")).toBe("not-stated");
    expect(WARNING_LEVEL_COLOUR_NAME["not-stated"]).toBe("");
  });

  it("claims no colour for a value outside the CAP list", () => {
    expect(severityLevel("Catastrophic" as WarningSeverity)).toBe("not-stated");
    expect(severityLevel("" as WarningSeverity)).toBe("not-stated");
    expect(severityLevel("extreme" as WarningSeverity)).toBe("not-stated");
  });
});

describe("level tables", () => {
  it("every table covers exactly the same levels", () => {
    const keys = (table: Record<string, string>) => Object.keys(table).sort();
    const expected = [...LEVELS].sort();
    for (const table of [
      WARNING_LEVEL_COLOUR_NAME,
      WARNING_LEVEL_GUIDANCE,
      WARNING_LEVEL_MAP_FILL,
      WARNING_LEVEL_SURFACE,
      WARNING_LEVEL_SWATCH,
    ]) {
      expect(keys(table)).toEqual(expected);
    }
  });

  it("every level has a non-empty label and guidance", () => {
    for (const level of LEVELS) {
      expect(WARNING_LEVEL_LABEL[level].trim()).not.toBe("");
      expect(WARNING_LEVEL_GUIDANCE[level].trim()).not.toBe("");
    }
  });

  it("uses the documented action words", () => {
    expect(WARNING_LEVEL_LABEL["be-aware"]).toBe("Be aware");
    expect(WARNING_LEVEL_LABEL["be-prepared"]).toBe("Be prepared");
    expect(WARNING_LEVEL_LABEL["take-action"]).toBe("Take action now");
  });

  it.each([
    ["none", "green"],
    ["green", "green"],
    ["be-aware", "yellow"],
    ["be-prepared", "amber"],
    ["take-action", "red"],
    ["not-stated", "grey"],
    ["unknown", "grey"],
  ] as const)("%s uses the %s colour tokens everywhere", (level, token) => {
    expect(WARNING_LEVEL_SURFACE[level]).toBe(
      `bg-gm-warning-${token}-bg text-gm-warning-${token}-fg`
    );
    expect(WARNING_LEVEL_SWATCH[level]).toBe(`bg-gm-warning-${token}-bg`);
    expect(WARNING_LEVEL_MAP_FILL[level]).toBe(
      `fill-gm-warning-${token}-bg stroke-gm-warning-${token}-border`
    );
  });

  it("never gives two different colours the same surface", () => {
    const coloured = (
      ["green", "be-aware", "be-prepared", "take-action"] as const
    ).map((level) => WARNING_LEVEL_SURFACE[level]);
    expect(new Set(coloured).size).toBe(coloured.length);
  });
});

describe("WARNING_SEVERITY_RANK", () => {
  it("sorts most severe first and Unknown last", () => {
    const severities: WarningSeverity[] = [
      "Unknown",
      "Minor",
      "Extreme",
      "Moderate",
      "Severe",
    ];
    const sorted = [...severities].sort(
      (a, b) => WARNING_SEVERITY_RANK[a] - WARNING_SEVERITY_RANK[b]
    );
    expect(sorted).toEqual([
      "Extreme",
      "Severe",
      "Moderate",
      "Minor",
      "Unknown",
    ]);
  });
});

describe("warningLevelHeading", () => {
  it("prints colour and action words together", () => {
    expect(warningLevelHeading("be-prepared")).toBe("Orange · Be prepared");
    expect(warningLevelHeading("be-aware")).toBe("Yellow · Be aware");
    expect(warningLevelHeading("take-action")).toBe("Red · Take action now");
  });

  it("does not repeat the colour when the words already start with it", () => {
    expect(warningLevelHeading("green")).toBe("Green alert");
  });

  it("prints only the words when nothing is active or no colour was issued", () => {
    expect(warningLevelHeading("none")).toBe("No active alerts");
    expect(warningLevelHeading("not-stated")).toBe("Severity not stated");
    expect(warningLevelHeading("unknown")).toBe("Status unavailable");
  });
});

describe("leadingInfo (the block people read first)", () => {
  const NOW = new Date("2026-10-18T14:00:00Z");
  const block = (name: string, changes: Record<string, unknown> = {}) => ({
    expires: "2026-10-18T16:00:00Z",
    language: "en",
    name,
    sequence: 0,
    severity: "Moderate" as WarningSeverity,
    ...changes,
  });
  const first = (...blocks: ReturnType<typeof block>[]) =>
    leadingInfo(blocks, NOW)?.name;

  it("takes the most severe block that still runs", () => {
    const red = block("red", { sequence: 1, severity: "Extreme" });
    const over = block("over", {
      expires: "2026-10-18T14:00:00Z",
      severity: "Extreme",
    });
    expect(first(block("yellow"), over, red)).toBe("red");
    expect(first(over, block("yellow"))).toBe("yellow");
  });

  it("keeps English before a stronger translation, and a started block before a later one", () => {
    const french = block("fr", { language: "fr", severity: "Extreme" });
    const later = block("later", {
      effective: "2026-10-18T15:00:00Z",
      severity: "Extreme",
    });
    expect(first(french, later, block("en"))).toBe("en");
  });

  it("puts an All Clear for one area after a block that still warns", () => {
    const clear = block("clear", {
      response_types: ["AllClear"],
      severity: "Severe",
    });
    expect(first(clear, block("yellow", { sequence: 1 }))).toBe("yellow");
    expect(first(clear)).toBe("clear");
  });

  it("reads a warning that was withdrawn as at that moment", () => {
    const evening = block("evening", {
      effective: "2026-10-18T13:00:00Z",
      severity: "Extreme",
    });
    const blocks = [
      evening,
      block("noon", { expires: "2026-10-18T13:30:00Z" }),
    ];
    expect(leadingInfo(blocks, NOW)?.name).toBe("evening");
    expect(leadingInfo(blocks, NOW, "2026-10-18T12:30:00Z")?.name).toBe("noon");
    expect(leadingInfo(blocks, NOW, null)?.name).toBe("evening");
  });

  it("reads equal blocks in the written order and answers nothing for none", () => {
    expect(first(block("b", { sequence: 1 }), block("a"))).toBe("a");
    expect(leadingInfo([], NOW)).toBeNull();
    expect(leadingInfo(undefined, NOW)).toBeNull();
  });
});
