import { describe, expect, it } from "vitest";
import type { ForecastDayData } from "@/lib/forecast-data";
import { showsTableTides } from "./hero-readings";

const high = { label: "High tide", value: "2:15 p.m." };
const low = { label: "Low tide", value: "7:45 a.m." };

function day(
  tides: { time: string; type: string }[],
  conditions: { label: string; value: string }[]
) {
  return { conditions, tides } as unknown as ForecastDayData;
}

describe("showsTableTides", () => {
  const table = [{ time: "14:15", type: "High" }];

  it("needs the note when a tide comes from the table", () => {
    expect(showsTableTides(day(table, []))).toBe(true);
    expect(showsTableTides(day(table, [high]))).toBe(true);
  });

  it("needs no note for the forecaster's own tides or for none", () => {
    expect(showsTableTides(day(table, [high, low]))).toBe(false);
    expect(showsTableTides(day([], []))).toBe(false);
  });
});
