import type { CapAlertPublicView } from "@barrelsgd/api-client";
import { describe, expect, it } from "vitest";
import type { AlertView } from "@/lib/alerts";
import {
  bannerLevel,
  formatClock,
  formatUpdated,
  freshness,
  isInForce,
  overallLevel,
  paginate,
  sortBySeverity,
  splitActive,
  statusLine,
  toAlertView,
} from "@/lib/alerts";
import { buildLlmsText } from "./llms-txt";

function alert(
  identifier: string,
  info: Record<string, unknown> = {},
  top: Record<string, unknown> = {}
): CapAlertPublicView {
  return {
    identifier,
    msg_type: "Alert",
    sent: "2026-10-18T12:00:00Z",
    status: "Actual",
    info: [
      {
        areas: [{ area_desc: "Grenada" }, { area_desc: "Grenada" }],
        certainty: "Likely",
        description: "Heavy rain",
        event: "Rain",
        headline: `Headline ${identifier}`,
        language: "en",
        severity: "Moderate",
        urgency: "Expected",
        ...info,
      },
    ],
    ...top,
  } as unknown as CapAlertPublicView;
}

const NOW = new Date("2026-10-18T14:00:00Z");

describe("toAlertView", () => {
  it("flattens the English info block and de-duplicates areas", () => {
    const view = toAlertView(alert("a"));
    expect(view?.areas).toEqual(["Grenada"]);
    expect(view?.level).toBe("be-aware");
  });

  it("returns null when there is no info block", () => {
    expect(toAlertView(alert("a", {}, { info: [] }))).toBeNull();
  });

  it.each([
    { onset: "2026-10-18T11:59:59Z", shown: false },
    { onset: "2026-10-18T08:00:45-04:00", shown: false },
    { onset: "2026-10-18T12:01:00Z", shown: true },
  ])("shows a separate onset only after issue ($onset)", ({ onset, shown }) => {
    const effective = "2026-10-18T11:00:00Z";
    const view = toAlertView(alert("a", { effective, onset }), NOW);

    expect(view?.effective).toBe(effective);
    expect(view?.expectedFrom).toBe(shown ? onset : null);
  });

  it.each([
    ["cancel message", { msg_type: "Cancel" }],
    ["cancelled", { lifecycle_state: "CANCELLED" }],
    ["replaced", { replaced_by_identifier: "b" }],
    [
      "ended early",
      { lifecycle_state: "EXPIRED", expired_at: "2026-10-18T13:00:00Z" },
    ],
  ])(
    "omits Expected from for a %s warning on the page and in llms.txt",
    (_, top) => {
      const expires = "2026-10-18T18:00:00Z";
      const onset = "2026-10-18T16:00:00Z";
      const effective = "2026-10-18T15:00:00Z";
      const view = toAlertView(
        alert("a", { effective, expires, onset }, top),
        NOW
      );
      expect(view?.expectedFrom).toBeNull();
      if (!view) throw new Error("Expected a warning view");
      const text = buildLlmsText("https://alerts.weather.gd", {
        active: [],
        past: [view],
      });
      expect(text).toContain(view.headline);
      expect(text).not.toContain(onset);
      expect(text).not.toContain("Starts ");
    }
  );

  it("keeps the expected onset in the history of a warning that expired on schedule", () => {
    const expires = "2026-10-18T13:59:00Z";
    const onset = "2026-10-18T13:00:00Z";
    const warning = alert(
      "a",
      { expires, onset },
      { lifecycle_state: "EXPIRED", expired_at: expires }
    );

    expect(toAlertView(warning, NOW)?.expectedFrom).toBe(onset);
  });
});

describe("a warning with two areas that end at different times", () => {
  const ends = (hour: number) => `2026-10-18T${hour}:00:00Z`;
  const both = () => {
    const [weaker] = alert("a", { expires: ends(16), severity: "Moderate" })
      .info as object[];
    const [stronger] = alert("a", {
      areas: [{ area_desc: "Carriacou" }],
      expires: ends(18),
      sequence: 1,
      severity: "Extreme",
    }).info as object[];
    return alert("a", {}, { info: [weaker, stronger] });
  };

  it("shows the stronger one while both run, and after the weaker one has ended", () => {
    for (const hour of [14, 17]) {
      const { actual } = splitActive([both()], new Date(ends(hour)));
      expect(actual.map((view) => [view.severity, view.areas])).toEqual([
        ["Extreme", ["Carriacou"]],
      ]);
    }
  });

  it("is over when the last one has ended", () => {
    expect(splitActive([both()], new Date(ends(18))).actual).toEqual([]);
  });

  it("names the other one, so nobody takes one level for all areas", () => {
    const [view] = splitActive([both()], NOW).actual;
    expect(view?.others.map((part) => [part.level, part.areas])).toEqual([
      ["be-aware", ["Grenada"]],
    ]);
  });
});

describe("a warning that starts later", () => {
  const tonight = alert("a", {
    effective: "2026-10-18T22:00:00Z",
    expires: "2026-10-19T04:00:00Z",
    id: "tonight",
    severity: "Extreme",
  });

  it("is not active and gives no level before its start", () => {
    const { actual } = splitActive([tonight], NOW);
    expect(actual).toEqual([]);
    expect(overallLevel(actual)).toBe("none");
    const begun = splitActive([tonight], new Date("2026-10-18T22:00:00Z"));
    expect(begun.actual).toHaveLength(1);
    expect(begun.later).toEqual([]);
  });

  it("is named beside the active ones, the next one to start first", () => {
    const tomorrow = alert("b", { effective: "2026-10-19T10:00:00Z" });
    const split = splitActive([tomorrow, tonight, alert("now")], NOW);
    expect(split.actual.map((view) => view.identifier)).toEqual(["now"]);
    expect(
      split.later.map((view) => [view.identifier, view.startsLater])
    ).toEqual([
      ["a", true],
      ["b", true],
    ]);
  });

  it("is never told as no active alerts", () => {
    const tomorrow = alert("b", { effective: "2026-10-19T10:00:00Z" });
    expect(statusLine(splitActive([tonight], NOW))).toBe(
      "1 alert starts later"
    );
    expect(statusLine(splitActive([tonight, tomorrow], NOW))).toBe(
      "2 alerts start later"
    );
  });

  it("is not named once it is cancelled, over or practice", () => {
    const { later } = splitActive(
      [
        { ...tonight, lifecycle_state: "CANCELLED" },
        { ...tonight, msg_type: "Cancel" },
        { ...tonight, replaced_by_identifier: "new" },
        { ...tonight, status: "Exercise" },
      ],
      NOW
    );
    expect(later).toEqual([]);
  });

  it("has a page that says so", () => {
    expect(toAlertView(tonight, NOW)).toMatchObject({
      severity: "Extreme",
      startsLater: true,
    });
  });

  it("waits for its start as well when it is an Update", () => {
    const { actual, later } = splitActive(
      [
        {
          ...tonight,
          msg_type: "Update",
          references: [
            {
              id: "r",
              identifier: "replaced",
              sender: "s",
              sent: tonight.sent,
              sequence: 0,
            },
          ],
        },
      ],
      NOW
    );
    expect(actual).toEqual([]);
    expect(later).toHaveLength(1);
  });

  it("does not raise the level of a part that is in effect", () => {
    const both = alert(
      "a",
      {},
      {
        info: [
          ...(alert("a", { expires: "2026-10-18T20:00:00Z" }).info ?? []),
          ...(tonight.info ?? []),
        ],
      }
    );
    const [view] = splitActive([both], NOW).actual;
    expect(view?.severity).toBe("Moderate");
    expect(view?.others.map((part) => part.level)).toEqual(["take-action"]);
  });

  /** One warning: this part now, the red one tonight. */
  const nowAndTonight = (info: Record<string, unknown>) => ({
    ...tonight,
    info: [...(alert("a", info).info ?? []), ...(tonight.info ?? [])],
  });

  it("is named when another part of the same alert is in effect, and counts once", () => {
    const split = splitActive([nowAndTonight({})], NOW);
    expect(split.actual.map((view) => view.level)).toEqual(["be-aware"]);
    expect(
      split.later.map((view) => [view.level, view.effective, view.startsLater])
    ).toEqual([["take-action", "2026-10-18T22:00:00Z", true]]);
    expect(statusLine(split)).toBe("Be aware · 1 active");
    expect(bannerLevel(split)).toBe("be-aware");
  });

  it("is told by its first part to start, by the most severe only between equal starts", () => {
    const part = (hour: number, severity: string, extra = {}) =>
      alert("a", {
        effective: `2026-10-18T${hour}:00:00Z`,
        expires: "2026-10-19T04:00:00Z",
        severity,
        ...extra,
      }).info ?? [];
    const clear = part(15, "Extreme", { response_types: ["AllClear"] });
    const soon = part(16, "Moderate");
    const [red, mild] = [part(22, "Extreme"), part(22, "Moderate")];
    for (const [info, level, hour] of [
      [[...soon, ...red], "be-aware", 16],
      [[...red, ...soon], "be-aware", 16],
      [[...clear, ...red, ...soon], "be-aware", 16],
      [[...mild, ...red], "take-action", 22],
    ] as const) {
      const { later } = splitActive([{ ...tonight, info: [...info] }], NOW);
      expect(later.map((view) => [view.level, view.effective])).toEqual([
        [level, `2026-10-18T${hour}:00:00Z`],
      ]);
    }
  });

  it("is never hidden by an All Clear that is in effect", () => {
    const clear = { response_types: ["AllClear"], severity: "Extreme" };
    for (const alerts of [
      [nowAndTonight(clear)],
      [alert("clear", clear), tonight],
    ]) {
      const split = splitActive(alerts, NOW);
      expect(split.later).toHaveLength(1);
      expect(statusLine(split)).toBe("1 alert starts later");
      expect(bannerLevel(split)).toBe("unknown");
    }
  });

  it("is not counted when it is an All Clear, but stays in the list", () => {
    const clear = {
      ...tonight,
      identifier: "clear",
      info: tonight.info?.map((part) => ({
        ...part,
        response_types: ["AllClear" as const],
      })),
    };
    const alone = splitActive([clear], NOW);
    expect(alone.later.map((view) => view.level)).toEqual(["all-clear"]);
    expect(statusLine(alone)).toBe("No active alerts");
    expect(bannerLevel(alone)).toBe("none");
    const both = splitActive([clear, tonight], NOW);
    expect(statusLine(both)).toBe("1 alert starts later");
    expect(bannerLevel(both)).toBe("unknown");
  });

  it("is not named beside a warning in effect when it is only an All Clear", () => {
    const split = splitActive(
      [
        {
          ...tonight,
          info: [
            ...(alert("a").info ?? []),
            ...(alert("a", {
              effective: "2026-10-18T22:00:00Z",
              response_types: ["AllClear"],
            }).info ?? []),
          ],
        },
      ],
      NOW
    );
    expect(split.actual).toHaveLength(1);
    expect(split.later).toEqual([]);
  });
});

describe("severity ordering", () => {
  it("puts the most severe, then most urgent, then newest first", () => {
    const views = [
      toAlertView(alert("minor", { severity: "Minor" })),
      toAlertView(
        alert("severe-later", { severity: "Severe", urgency: "Future" })
      ),
      toAlertView(
        alert("severe-now", { severity: "Severe", urgency: "Immediate" })
      ),
      toAlertView(alert("extreme", { severity: "Extreme" })),
    ] as AlertView[];
    expect(sortBySeverity(views).map((v) => v.identifier)).toEqual([
      "extreme",
      "severe-now",
      "severe-later",
      "minor",
    ]);
  });

  it("lets the worst alert set the overall level", () => {
    const split = splitActive(
      [alert("a", { severity: "Minor" }), alert("b", { severity: "Severe" })],
      NOW
    );
    expect(overallLevel(split.actual)).toBe("be-prepared");
    expect(statusLine(split)).toBe("Be prepared · 2 active");
    expect(statusLine(splitActive([], NOW))).toBe("No active alerts");
  });

  it("says plainly when the only alert states no severity", () => {
    const split = splitActive([alert("u", { severity: "Unknown" })], NOW);
    expect(overallLevel(split.actual)).toBe("not-stated");
    expect(statusLine(split)).toBe("Severity not stated · 1 active");
  });

  it("drops a replaced alert from the active list", () => {
    const { actual } = splitActive(
      [alert("old", {}, { replaced_by_identifier: "new" })],
      NOW
    );
    expect(actual).toEqual([]);
  });
});

describe("active filtering", () => {
  it("drops expired alerts, cancel messages and non-Actual messages", () => {
    const { actual } = splitActive(
      [
        alert("live", { expires: "2026-10-18T20:00:00Z" }),
        alert("ended", { expires: "2026-10-18T13:00:00Z" }),
        alert("cancel", {}, { msg_type: "Cancel" }),
        alert("drill", {}, { status: "Exercise" }),
      ],
      NOW
    );
    expect(actual.map((v) => v.identifier)).toEqual(["live"]);
  });

  it("treats an alert without an expiry as in force", () => {
    const view = toAlertView(alert("a")) as AlertView;
    expect(isInForce(view, NOW)).toBe(true);
  });
});

describe("freshness", () => {
  it("is fresh under five minutes and stale from five", () => {
    const fetched = new Date("2026-10-18T13:57:00Z");
    expect(freshness(fetched, NOW)).toEqual({ ageMinutes: 3, stale: false });
    expect(freshness(new Date("2026-10-18T13:55:00Z"), NOW).stale).toBe(true);
  });

  it("formats the clock in Grenada time (UTC-4)", () => {
    expect(formatClock(new Date("2026-10-18T14:05:00Z"))).toBe("10:05");
  });

  it("formats the date and time a feed was read, in Grenada time", () => {
    expect(formatUpdated(new Date("2026-10-18T14:05:00Z"))).toBe(
      "18 Oct 2026, 10:05"
    );
  });
});

describe("paginate", () => {
  const items = Array.from({ length: 45 }, (_, i) => i);
  it("slices and clamps the page", () => {
    expect(paginate(items, "2", 20).items[0]).toBe(20);
    expect(paginate(items, "99", 20).page).toBe(3);
    expect(paginate(items, "-4", 20).page).toBe(1);
    expect(paginate(items, "abc", 20).page).toBe(1);
    expect(paginate([], undefined).pageCount).toBe(1);
  });
});

describe("an All Clear with a high severity", () => {
  const clear = alert("clear", {
    response_types: ["AllClear"],
    severity: "Extreme",
  });

  it("says all clear, never to take action", () => {
    expect(toAlertView(clear, NOW)?.level).toBe("all-clear");
  });

  it("gives the level only when nothing else is in effect", () => {
    const { actual } = splitActive(
      [clear, alert("warning", { severity: "Moderate" })],
      NOW
    );
    expect(actual.map((view) => view.identifier)).toEqual(["warning", "clear"]);
    expect(overallLevel(actual)).toBe("be-aware");
    expect(statusLine({ actual, later: [] })).toBe("Be aware · 1 active");
    const alone = splitActive([clear], NOW);
    expect(statusLine(alone)).toBe("All clear");
    expect(bannerLevel(alone)).toBe("all-clear");
  });
});
