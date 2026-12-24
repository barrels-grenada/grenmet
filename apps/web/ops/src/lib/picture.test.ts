import { describe, expect, it } from "vitest";
import {
  formatDayTime,
  formatTime,
  isSevere,
  newestFirst,
  redactForWall,
} from "@/lib/picture";

describe("picture helpers", () => {
  it("treats severe, critical and extreme as severe, case-insensitively", () => {
    expect(isSevere("Severe")).toBe(true);
    expect(isSevere("warning")).toBe(false);
  });

  it("orders newest first without changing the input", () => {
    const items = [
      { occurred_at: "2026-12-16T10:00:00Z" },
      { occurred_at: "2026-12-16T11:00:00Z" },
    ];
    expect(newestFirst(items)[0]).toBe(items[1]);
    expect(items[0]?.occurred_at).toBe("2026-12-16T10:00:00Z");
  });

  it("does not show Invalid Date for a bad time", () => {
    expect(formatTime("not a time")).toBe("unknown time");
  });
});

describe("formatDayTime", () => {
  it.each([
    ["2026-12-24T22:00:00Z", "Thu 24 Dec, 18:00"],
    // Still the evening of the day before in Grenada.
    ["2027-01-01T03:30:00Z", "Thu 31 Dec, 23:30"],
    ["2026-12-24T18:00:00-04:00", "Thu 24 Dec, 18:00"],
    ["not a time", "unknown time"],
  ])("says the day and the time in Grenada (%s)", (iso, words) => {
    expect(formatDayTime(iso)).toBe(words);
  });
});

describe("redactForWall", () => {
  it("keeps the ops log count but drops every title", () => {
    const item = (id: string, title: string) => ({
      id,
      title,
      severity: "info",
      occurred_at: "2026-12-16T11:00:00Z",
      valid_until: null,
    });
    const out = redactForWall({
      organisation_id: "o",
      generated_at: "2026-12-16T12:00:00Z",
      sections: [
        {
          key: "opslog",
          enabled: true,
          items: [item("e1", "Spoke to J. Smith"), item("e2", "x")],
        },
        { key: "incidents", enabled: true, items: [item("i1", "Gate fault")] },
      ],
    });
    const log = out.sections.find((s) => s.key === "opslog");
    expect(log?.items).toHaveLength(2);
    expect(JSON.stringify(log)).not.toContain("Smith");
    expect(JSON.stringify(log)).not.toContain("e1");
    expect(out.sections[1]?.items[0]?.title).toBe("Gate fault");
  });
});
