import { describe, expect, it } from "vitest";
import {
  formatSectors,
  isSectorKey,
  parseSectors,
  SECTORS,
  sectorLabel,
} from "./sectors";

describe("SECTORS", () => {
  it("lists the six Plan your week sectors with unique keys and labels", () => {
    expect(SECTORS.map((s) => s.value)).toEqual([
      "tourism",
      "marine",
      "aviation",
      "agriculture",
      "health",
      "roads-transport",
    ]);
    expect(new Set(SECTORS.map((s) => s.label)).size).toBe(SECTORS.length);
  });
});

describe("isSectorKey", () => {
  it("accepts only listed keys, exactly", () => {
    expect(isSectorKey("marine")).toBe(true);
    expect(isSectorKey("Marine")).toBe(false);
    expect(isSectorKey("")).toBe(false);
    expect(isSectorKey("constructor")).toBe(false);
  });
});

describe("parseSectors", () => {
  it("returns menu order, each once, whatever the stored order", () => {
    expect(parseSectors("health,marine,health,tourism")).toEqual([
      "tourism",
      "marine",
      "health",
    ]);
  });

  it("trims spaces and drops unknown names", () => {
    expect(parseSectors(" marine , nonsense ,aviation")).toEqual([
      "marine",
      "aviation",
    ]);
  });

  it("is empty for null, undefined and empty strings", () => {
    expect(parseSectors(null)).toEqual([]);
    expect(parseSectors(undefined)).toEqual([]);
    expect(parseSectors("")).toEqual([]);
  });
});

describe("formatSectors", () => {
  it("writes menu order, comma-separated", () => {
    expect(formatSectors(["health", "tourism"])).toBe("tourism,health");
  });

  it("is empty when untagged", () => {
    expect(formatSectors([])).toBe("");
  });

  it("round-trips with parseSectors", () => {
    const stored = "tourism,agriculture,roads-transport";
    expect(formatSectors(parseSectors(stored))).toBe(stored);
  });
});

describe("sectorLabel", () => {
  it("returns the label for a key", () => {
    expect(sectorLabel("roads-transport")).toBe("Roads & transport");
  });
});
