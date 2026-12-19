import type { WeatherImage } from "@barrelsgd/api-client";
import { describe, expect, it } from "vitest";
import type { ImagesBySynoptic } from "@/db/wxwatch/queries";
import { relativeTime, summarizeImagery } from "./home-data";

function image(overrides: Partial<WeatherImage> = {}): WeatherImage {
  return {
    observationTime: "2026-09-09T06:00:00Z",
    ...overrides,
  } as WeatherImage;
}

const EMPTY_SLOTS = {
  "00": null,
  "03": null,
  "06": null,
  "09": null,
  "12": null,
  "15": null,
  "18": null,
  "21": null,
};

describe("summarizeImagery", () => {
  it("counts captured slots against the full synoptic day and finds the newest frame", () => {
    const groups: ImagesBySynoptic = [
      {
        name: "goes19",
        synopticImages: {
          ...EMPTY_SLOTS,
          "00": image({ observationTime: "2026-09-09T00:00:00Z" }),
          "06": image({ observationTime: "2026-09-09T06:00:00Z" }),
        },
      },
      {
        name: "model",
        synopticImages: {
          ...EMPTY_SLOTS,
          "12": image({ observationTime: "2026-09-09T12:00:00Z" }),
        },
      },
    ];

    const summary = summarizeImagery(groups);

    expect(summary.captured).toBe(3);
    expect(summary.expected).toBe(16);
    expect(summary.sources).toBe(2);
    expect(summary.latest?.observationTime).toBe("2026-09-09T12:00:00Z");
  });

  it("reports an empty day without a latest frame", () => {
    expect(summarizeImagery([])).toEqual({
      captured: 0,
      expected: 0,
      latest: null,
      sources: 0,
    });
  });
});

describe("relativeTime", () => {
  const now = new Date("2026-09-09T12:00:00Z").getTime();

  it.each([
    ["2026-09-09T11:59:40Z", "Just now"],
    ["2026-09-09T11:48:00Z", "12 min ago"],
    ["2026-09-09T09:00:00Z", "3 h ago"],
    ["2026-09-07T12:00:00Z", "2 d ago"],
    ["2026-09-09T12:30:00Z", "Scheduled"],
  ])("renders %s as %s", (value, expected) => {
    expect(relativeTime(value, now)).toBe(expected);
  });

  it("does not invent an age for missing or unparseable stamps", () => {
    expect(relativeTime(null, now)).toBe("Unknown");
    expect(relativeTime("not a date", now)).toBe("Unknown");
  });
});
