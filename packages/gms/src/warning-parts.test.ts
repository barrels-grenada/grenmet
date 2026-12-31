import { describe, expect, it } from "vitest";
import type { WarningPart } from "./warning-parts";
import {
  cancelledWarning,
  otherParts,
  partInEffect,
  partLevel,
  partOnPage,
  partToTell,
  partWithdrawn,
} from "./warning-parts";
import table from "./warning-parts.cases.json" with { type: "json" };

// The same table as apps/api/fastapi/tests/cap/test_leading.py, so the API and the
// web apps answer the three questions alike.

interface Row {
  areas: string[];
  from?: string;
  id: string;
  language?: string;
  responses?: string[] | null;
  severity: string;
  until?: string;
}

interface Case {
  inEffect: string | null;
  name: string;
  now: string;
  others: string[];
  parts: Row[];
  toTell: string;
  withdrawn: string;
}

const time = (clock: string) => `2026-10-18T${clock}:00Z`;

function parts(rows: Row[]): (WarningPart & { id: string })[] {
  return rows.map((row, sequence) => ({
    areas: row.areas.map((area_desc) => ({ area_desc })),
    effective: row.from ? time(row.from) : null,
    expires: row.until ? time(row.until) : null,
    id: row.id,
    language: row.language ?? "en",
    response_types: row.responses === undefined ? [] : row.responses,
    sequence,
    severity: row.severity as WarningPart["severity"],
  }));
}

describe("the parts of a warning", () => {
  it.each(table.cases as Case[])("$name", (row) => {
    const now = new Date(time(row.now));
    const infos = parts(row.parts);
    const told = partToTell(infos, now);

    expect({
      inEffect: partInEffect(infos, now)?.id ?? null,
      others: otherParts(infos, told, now).map((part) => part.id),
      toTell: told?.id,
      withdrawn: partWithdrawn(infos, now)?.id,
    }).toEqual({
      inEffect: row.inEffect,
      others: row.others,
      toTell: row.toTell,
      withdrawn: row.withdrawn,
    });
  });

  it("compares area names with a very long run of blanks at once", () => {
    // Area names come from other senders too: no pattern may search such a run.
    const areas = [{ area_desc: `North${"\t".repeat(200_000)}South` }];
    const english = { areas, id: "en", language: "en", sequence: 0 };
    const french = { ...english, id: "fr", language: "fr", sequence: 1 };
    expect(otherParts([english, french], english, new Date())).toEqual([]);
  });

  it("has no answer for a warning without parts", () => {
    const now = new Date(time("14:00"));
    for (const none of [null, undefined, []]) {
      expect(partInEffect(none, now)).toBeNull();
      expect(partToTell(none, now)).toBeNull();
      expect(partWithdrawn(none, now)).toBeNull();
      expect(otherParts(none, null, now)).toEqual([]);
    }
  });
});

describe("the level that a page names", () => {
  it("is that of the severity, but an All Clear has none", () => {
    const severity = "Extreme" as const;
    expect(partLevel({ severity })).toBe("take-action");
    expect(partLevel({ response_types: ["AllClear"], severity })).toBe(
      "all-clear"
    );
    expect(partLevel({})).toBe("not-stated");
  });
});

describe("the warning that a Cancel message ended", () => {
  const references = [
    { identifier: "replaced before", sequence: 1 },
    { identifier: "withdrawn", sequence: 0 },
  ];
  const cancel = { identifier: "c", msg_type: "Cancel", references };

  it("is the first that it names", () => {
    expect(cancelledWarning(cancel)).toBe("withdrawn");
  });

  it("is none for another message, or without a reference", () => {
    expect(cancelledWarning({ ...cancel, msg_type: "Update" })).toBeNull();
    expect(cancelledWarning({ ...cancel, references: [] })).toBeNull();
    expect(cancelledWarning({ ...cancel, references: undefined })).toBeNull();
  });

  it("is never the message itself", () => {
    expect(cancelledWarning({ ...cancel, identifier: "withdrawn" })).toBe(
      "replaced before"
    );
  });
});

describe("partOnPage (the page of one warning)", () => {
  const info = parts([
    {
      areas: ["North"],
      from: "10:00",
      id: "north",
      severity: "Severe",
      until: "12:00",
    },
    {
      areas: ["South"],
      from: "12:00",
      id: "south",
      severity: "Severe",
      until: "20:00",
    },
  ]);
  const page = (clock: string, expired_at?: string) =>
    partOnPage({ expired_at, info }, new Date(time(clock)))?.id;

  it("shows what is in effect, before that what comes", () => {
    expect(page("09:00")).toBe("north");
    expect(page("11:00")).toBe("north");
    expect(page("13:00")).toBe("south");
  });

  it("keeps showing what was in effect when the warning was withdrawn", () => {
    expect(page("13:00", time("11:59"))).toBe("north");
    expect(page("23:00", time("13:00"))).toBe("south");
  });
});
