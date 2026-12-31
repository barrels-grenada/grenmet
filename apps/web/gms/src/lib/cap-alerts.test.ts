import { describe, expect, it } from "vitest";
import type { AlertsResult, GreenStatus, LaterWarning } from "@/lib/cap-alerts";
import {
  alertsDisplayLevel,
  alertsLevel,
  alertsSummary,
  exerciseStatuses,
  onlyGroups,
  warningVersion,
} from "@/lib/cap-alerts";

const NONE: AlertsResult = { status: "ok", activeCount: 0, groups: [] };
const LATER: LaterWarning = {
  areas: ["South"],
  event: "Gale Warning",
  expires: "2026-10-19T04:00:00Z",
  group: "Wind",
  headline: "Gales tonight",
  identifier: "GD-LATER",
  severity: "Extreme",
  starts: "2026-10-18T22:00:00Z",
  status: "Actual",
};
const COMING: AlertsResult = { ...NONE, later: [LATER] };
const green = (
  count: number,
  overrides: Partial<Extract<GreenStatus, { status: "ok" }>> = {}
): GreenStatus => ({
  status: "ok",
  count,
  other: 0,
  complete: true,
  ...overrides,
});

describe("alertsSummary with the GMS outlook", () => {
  it("says no active alerts only when the outlook is read in full and empty", () => {
    expect(alertsSummary(NONE)).toBe("No active alerts");
    expect(alertsSummary(NONE, green(0))).toBe("No active alerts");
  });

  it("names Green alerts in effect, singular and plural", () => {
    expect(alertsSummary(NONE, green(1))).toBe("Green alert in effect");
    expect(alertsSummary(NONE, green(2))).toBe("2 Green alerts in effect");
  });

  it("is never an all-clear when Green alerts cannot be read", () => {
    expect(alertsSummary(NONE, { status: "unavailable" })).toBe(
      "Green alerts unavailable"
    );
  });

  it("is never an all-clear for an incomplete read with nothing listed", () => {
    expect(alertsSummary(NONE, green(0, { complete: false }))).toBe(
      "Alert information may be incomplete"
    );
  });

  it("names Green alerts in effect and says the list may be incomplete", () => {
    expect(alertsSummary(NONE, green(1, { complete: false }))).toBe(
      "Green alert in effect · may be incomplete"
    );
  });

  it("names GMS items in effect that are not yet warnings, never 'no alerts'", () => {
    expect(alertsSummary(NONE, green(0, { other: 1 }))).toBe(
      "GMS alert in effect"
    );
    expect(alertsSummary(NONE, green(1, { other: 3 }))).toBe(
      "3 GMS alerts in effect"
    );
  });

  it("keeps the CAP wording when a warning is in effect", () => {
    const warning: AlertsResult = {
      status: "ok",
      activeCount: 1,
      groups: [
        {
          name: "Flood",
          alerts: [
            {
              identifier: "a",
              event: "Flood Watch",
              headline: "Flooding possible",
              severity: "Moderate",
              status: "Actual",
              areas: [],
              expires: null,
            },
          ],
        },
      ],
    };
    expect(alertsSummary(warning, green(2))).toBe("Be aware · 1 active");
  });
});

describe("alertsDisplayLevel", () => {
  it("is calm only when the outlook is read in full and empty", () => {
    expect(alertsDisplayLevel(NONE, green(0))).toBe("none");
    expect(alertsDisplayLevel(NONE, green(1))).toBe("none");
    expect(alertsDisplayLevel(NONE)).toBe("none");
  });

  it("is grey when Green alerts are unreadable", () => {
    expect(alertsDisplayLevel(NONE, { status: "unavailable" })).toBe("unknown");
  });

  it("is grey for an incomplete read with nothing listed, and for other GMS items", () => {
    expect(alertsDisplayLevel(NONE, green(0, { complete: false }))).toBe(
      "unknown"
    );
    expect(alertsDisplayLevel(NONE, green(0, { other: 1 }))).toBe("unknown");
  });

  it("is grey for an incomplete read even when Green items are listed", () => {
    expect(alertsDisplayLevel(NONE, green(1, { complete: false }))).toBe(
      "unknown"
    );
    expect(alertsDisplayLevel(NONE, green(3, { complete: false }))).toBe(
      "unknown"
    );
  });
});

describe("a warning that starts later", () => {
  it("is named instead of no active alerts, and gives no level or colour", () => {
    expect(alertsSummary(COMING)).toBe("1 alert starts later");
    expect(alertsSummary({ ...NONE, later: [LATER, LATER] }, green(0))).toBe(
      "2 alerts start later"
    );
    expect(alertsLevel(COMING)).toBe("none");
    // Grey: neither its own red nor the calm colour of an empty list.
    expect(alertsDisplayLevel(COMING)).toBe("unknown");
    expect(alertsDisplayLevel(COMING, green(1))).toBe("unknown");
  });

  it("never hides what is in effect or could not be read", () => {
    expect(alertsSummary(COMING, green(0, { other: 1 }))).toBe(
      "GMS alert in effect · 1 alert starts later"
    );
    expect(alertsSummary(COMING, { status: "unavailable" })).toBe(
      "Green alerts unavailable · 1 alert starts later"
    );
  });

  it("is not counted when it is a drill, but the drill is labelled", () => {
    const drill: AlertsResult = {
      ...NONE,
      later: [{ ...LATER, status: "Exercise" }],
    };
    expect(alertsSummary(drill)).toBe("No active alerts");
    expect(alertsDisplayLevel(drill)).toBe("none");
    expect(exerciseStatuses(drill)).toEqual(["Exercise"]);
    expect(exerciseStatuses(onlyGroups(drill, ["Tsunami"]))).toEqual([]);
  });
});

describe("warningVersion", () => {
  it.each([
    ["words", { headline: "Storm tonight" }],
    ["event", { event: "Storm Warning" }],
    ["areas", { areas: ["South", "Carriacou"] }],
    ["level", { severity: "Severe" }],
    ["start", { starts: "2026-10-18T23:00:00Z" }],
    ["end", { expires: "2026-10-19T05:00:00Z" }],
    ["message", { identifier: "GD-UPDATE" }],
    ["status", { status: "Exercise" }],
  ] satisfies [string, Partial<LaterWarning>][])(
    "changes when a warning goes on with another %s",
    (_, change) => {
      const next = { ...NONE, later: [{ ...LATER, ...change }] };
      expect(warningVersion(next)).not.toBe(warningVersion(COMING));
    }
  );
});
