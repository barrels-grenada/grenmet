import type {
  CapAlertPublicView,
  CapAreaPublic,
  CapInfoPublic,
} from "@barrelsgd/api-client";
import { describe, expect, it } from "vitest";
import {
  cancelledWarnings,
  formatWarningTime,
  hasWarningPage,
  recentlyEnded,
  toWarningDetail,
  warningHref,
} from "@/lib/warning-detail";

const LOCAL_SIX_PM = /6:00\s?pm AST$/u;
const ENDS_AST = /AST$/u;

function info(overrides: Partial<CapInfoPublic> = {}): CapInfoPublic {
  return {
    areas: [{ area_desc: "St. George" } as CapAreaPublic],
    certainty: "Likely",
    description: "Heavy showers tonight; 50 to 100 mm possible.",
    event: "Heavy Rainfall Watch",
    expires: "2026-09-25T10:00:00Z",
    headline: "Heavy rainfall likely from tonight",
    id: "00000000-0000-0000-0000-000000000001",
    instruction: "Avoid crossing flooded roads.",
    language: "en",
    onset: "2026-09-24T22:00:00Z",
    sequence: 0,
    severity: "Moderate",
    urgency: "Expected",
    ...overrides,
  };
}

function alert(
  overrides: Partial<CapAlertPublicView> = {}
): CapAlertPublicView {
  return {
    created_at: "2026-09-24T12:00:00Z",
    created_by_user_id: "00000000-0000-0000-0000-000000000009",
    id: "00000000-0000-0000-0000-000000000002",
    identifier: "urn:oid:2.49.0.1.308.0.2026.1",
    info: [info()],
    lifecycle_state: "PUBLISHED",
    msg_type: "Alert",
    scope: "Public",
    sender: "gms@gaa.gd",
    sent: "2026-09-24T12:00:00Z",
    status: "Actual",
    updated_at: "2026-09-24T12:00:00Z",
    ...overrides,
  } as CapAlertPublicView;
}

describe("formatWarningTime", () => {
  it("states Grenada local time with the zone", () => {
    expect(formatWarningTime("2026-09-24T22:00:00Z")).toMatch(LOCAL_SIX_PM);
  });

  it("returns null for missing or invalid times", () => {
    expect(formatWarningTime(null)).toBeNull();
    expect(formatWarningTime("not a date")).toBeNull();
  });
});

describe("warningHref", () => {
  it("encodes CAP identifiers safely", () => {
    expect(warningHref("urn:oid:2.49.0.1")).toBe(
      "/alerts/urn%3Aoid%3A2.49.0.1"
    );
  });
});

const references = [
  { id: "r2", identifier: "older", sender: "s", sent: "x", sequence: 1 },
  { id: "r1", identifier: "withdrawn", sender: "s", sent: "x", sequence: 0 },
];

describe("cancelledWarnings", () => {
  it("are the warnings that a Cancel message names, in its order", () => {
    expect(
      cancelledWarnings(alert({ msg_type: "Cancel", references }))
    ).toEqual(["withdrawn", "older"]);
  });

  it("are none for a warning, or a Cancel without a reference", () => {
    expect(cancelledWarnings(alert({ references }))).toEqual([]);
    expect(
      cancelledWarnings(alert({ msg_type: "Cancel", references: [] }))
    ).toEqual([]);
  });

  it("never send a page to itself", () => {
    expect(
      cancelledWarnings(
        alert({ identifier: "withdrawn", msg_type: "Cancel", references })
      )
    ).toEqual(["older"]);
  });
});

describe("which text of a warning the public reads", () => {
  const morning = info({
    effective: "2026-09-24T06:00:00Z",
    expires: "2026-09-24T10:00:00Z",
    headline: "Morning",
    instruction: "Leave the beach.",
    sequence: 0,
  });
  const evening = info({
    effective: "2026-09-24T18:00:00Z",
    expires: "2026-09-24T22:00:00Z",
    headline: "Evening",
    instruction: "Stay inside.",
    sequence: 1,
  });
  const read = (at: string, overrides: Partial<CapAlertPublicView> = {}) =>
    toWarningDetail(
      alert({ info: [morning, evening], ...overrides }),
      new Date(at)
    );

  it("is the first block while that one counts", () => {
    expect(read("2026-09-24T08:00:00Z")?.headline).toBe("Morning");
  });

  it("is never a block that is over while another one is still to come", () => {
    const detail = read("2026-09-24T12:00:00Z");
    expect(detail).toMatchObject({
      ended: null,
      headline: "Evening",
      instruction: "Stay inside.",
    });
  });

  it("is a block that has started before one that has not", () => {
    const detail = read("2026-09-24T08:00:00Z", {
      info: [
        { ...evening, sequence: 0 },
        { ...morning, sequence: 1 },
      ],
    });
    expect(detail?.headline).toBe("Morning");
  });

  it("is the block in effect in another language before an English one that is over", () => {
    const detail = read("2026-09-24T19:00:00Z", {
      info: [morning, { ...evening, headline: "Soir", language: "fr" }],
    });
    expect(detail?.headline).toBe("Soir");
  });

  it("says that a block is still to start, and keeps the other ones beside it", () => {
    expect(read("2026-09-24T12:00:00Z")).toMatchObject({
      others: [],
      startsLater: true,
    });
    const now = read("2026-09-24T08:00:00Z");
    expect(now?.startsLater).toBe(false);
    expect(
      now?.others.map((part) => [part.headline, part.instruction])
    ).toEqual([["Evening", "Stay inside."]]);
  });

  it("stays the text that was in effect when the warning was withdrawn", () => {
    const withdrawn = {
      expired_at: "2026-09-24T20:00:00Z",
      lifecycle_state: "CANCELLED",
    } as const;
    expect(read("2026-09-26T12:00:00Z", withdrawn)?.headline).toBe("Evening");
  });
});

describe("a Cancel message with a text of its own", () => {
  const now = new Date("2026-09-24T12:00:00Z");
  const cancel = alert({
    lifecycle_state: "PUBLISHED",
    msg_type: "Cancel",
    note: "The rain has moved away",
    references,
    sent: "2026-09-24T11:00:00Z",
  });

  it("is cancelled from the moment it was sent, never in force", () => {
    const detail = toWarningDetail(cancel, now);
    expect(detail).toMatchObject({
      cancellationReason: "The rain has moved away",
      cancels: ["withdrawn", "older"],
      ended: "cancelled",
      instruction: "Avoid crossing flooded roads.",
    });
    expect(detail?.endedAt).toBe(formatWarningTime("2026-09-24T11:00:00Z"));
  });

  it("is not a second ended warning in the list, also when it is marked expired", () => {
    expect(
      recentlyEnded(
        [
          {
            ...cancel,
            expired_at: "2026-09-24T11:30:00Z",
            lifecycle_state: "EXPIRED",
          },
        ],
        now
      )
    ).toEqual([]);
  });

  it("a warning has no such list and no note as its reason", () => {
    expect(
      toWarningDetail(alert({ note: "For the CAP file" }), now)
    ).toMatchObject({ cancellationReason: null, cancels: null });
  });
});

describe("a warning with several text blocks", () => {
  const now = new Date("2026-09-24T23:00:00Z");
  const weaker = info({
    expires: "2026-09-25T00:00:00Z",
    severity: "Moderate",
  });
  const stronger = info({
    expires: "2026-09-25T10:00:00Z",
    headline: "Red warning",
    sequence: 1,
    severity: "Extreme",
  });

  it("opens with the most severe one in effect", () => {
    const shown = toWarningDetail(alert({ info: [weaker, stronger] }), now);
    expect(shown).toMatchObject({
      headline: "Red warning",
      severity: "Extreme",
    });
  });

  it("does not open with one that has ended", () => {
    const over = { ...stronger, expires: "2026-09-24T22:30:00Z" };
    const shown = toWarningDetail(alert({ info: [over, weaker] }), now);
    expect(shown?.severity).toBe("Moderate");
  });
});

describe("hasWarningPage", () => {
  it("only Actual warnings have a page; drills do not", () => {
    expect(hasWarningPage("Actual")).toBe(true);
    for (const status of ["Exercise", "Test", "System", "Draft"]) {
      expect(hasWarningPage(status)).toBe(false);
    }
  });
});

describe("toWarningDetail", () => {
  const now = new Date("2026-09-24T12:00:00Z");

  it("maps the content contract: expect, do, where, when, how likely", () => {
    const detail = toWarningDetail(alert(), now);
    expect(detail).toMatchObject({
      areas: ["St. George"],
      certainty: "Likely",
      ended: null,
      event: "Heavy Rainfall Watch",
      instruction: "Avoid crossing flooded roads.",
      whatToExpect: "Heavy showers tonight; 50 to 100 mm possible.",
    });
    expect(detail?.starts).toMatch(ENDS_AST);
  });

  it("prefers the English info block", () => {
    const detail = toWarningDetail(
      alert({
        info: [
          info({ headline: "Fortes pluies", language: "fr", sequence: 0 }),
          info({ language: "en-GB", sequence: 1 }),
        ],
      }),
      now
    );
    expect(detail?.headline).toBe("Heavy rainfall likely from tonight");
  });

  it("treats a blank instruction as absent", () => {
    expect(
      toWarningDetail(alert({ info: [info({ instruction: "  " })] }), now)
        ?.instruction
    ).toBeNull();
  });

  it("marks cancelled and expired alerts as ended", () => {
    expect(
      toWarningDetail(
        alert({
          cancellation_reason: "Hazard has ended",
          lifecycle_state: "CANCELLED",
        }),
        now
      )
    ).toMatchObject({
      cancellationReason: "Hazard has ended",
      ended: "cancelled",
    });
    expect(
      toWarningDetail(alert({ lifecycle_state: "EXPIRED" }), now)?.ended
    ).toBe("expired");
  });

  it("returns null without an info block", () => {
    expect(toWarningDetail(alert({ info: [] }), now)).toBeNull();
  });

  it("recognizes natural expiry without treating a replacement as an all-clear", () => {
    const later = new Date("2026-09-25T12:00:00Z");
    expect(toWarningDetail(alert(), later)?.ended).toBe("expired");
    expect(
      toWarningDetail(
        alert({ replaced_by_identifier: "urn:grenmet:cap:new" }),
        later
      )?.ended
    ).toBeNull();
  });
});

describe("recentlyEnded", () => {
  const now = new Date("2026-09-25T12:00:00Z");

  it("keeps real warnings that ended in the last 24 hours, newest first", () => {
    const ended = recentlyEnded(
      [
        alert({
          expired_at: "2026-09-25T02:00:00Z",
          identifier: "a",
          lifecycle_state: "EXPIRED",
        }),
        alert({
          expired_at: "2026-09-25T10:00:00Z",
          identifier: "b",
          lifecycle_state: "CANCELLED",
        }),
        alert({
          expired_at: "2026-09-23T10:00:00Z",
          identifier: "old",
          lifecycle_state: "EXPIRED",
        }),
      ],
      now
    );
    expect(ended.map((e) => [e.identifier, e.how])).toEqual([
      ["b", "cancelled"],
      ["a", "expired"],
    ]);
  });

  it("looks back as far as the window it is given", () => {
    const thirtyDays = 30 * 24 * 60 * 60 * 1000;
    const alerts = [
      alert({
        expired_at: "2026-09-10T10:00:00Z",
        identifier: "two-weeks",
        lifecycle_state: "EXPIRED",
      }),
      alert({
        expired_at: "2026-08-01T10:00:00Z",
        identifier: "too-old",
        lifecycle_state: "EXPIRED",
      }),
    ];
    expect(recentlyEnded(alerts, now)).toEqual([]);
    expect(
      recentlyEnded(alerts, now, thirtyDays).map((e) => e.identifier)
    ).toEqual(["two-weeks"]);
  });

  it("never shows an exercise as an all-clear", () => {
    expect(
      recentlyEnded(
        [
          alert({
            expired_at: "2026-09-25T10:00:00Z",
            lifecycle_state: "EXPIRED",
            status: "Exercise",
          }),
        ],
        now
      )
    ).toEqual([]);
  });

  it("shows natural expiry but excludes superseded messages", () => {
    const result = recentlyEnded(
      [
        alert({ identifier: "natural" }),
        alert({
          identifier: "replaced",
          lifecycle_state: "EXPIRED",
          replaced_by_identifier: "new-message",
        }),
      ],
      now
    );
    expect(result.map((item) => item.identifier)).toEqual(["natural"]);
  });
});
