import { describe, expect, it } from "vitest";
import { reportState } from "./report-state";

const NOW = new Date("2026-12-23T16:00:00-04:00");

describe("reportState", () => {
  it("does not call a bulletin finished before it starts", () => {
    const values = {
      validFrom: "2026-12-24T06:00",
      validTo: "2026-12-25T06:00",
    };
    expect(reportState(false, values, NOW)).toBe("not-yet");
  });

  it("follows the feed for one in force and one that is over", () => {
    const values = {
      validFrom: "2026-12-22T06:00",
      validTo: "2026-12-23T06:00",
    };
    expect(reportState(true, values, NOW)).toBe("in-force");
    expect(reportState(false, values, NOW)).toBe("over");
  });
});
