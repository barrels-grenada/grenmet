import { describe, expect, it } from "vitest";
import type { WarningPart } from "./warning-parts";
import {
  otherParts,
  partInEffect,
  partOnPage,
  partsInEffect,
  partsStandingIn,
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
  replaced?: { at: string; parts: Row[] };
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
    const early = new Set<string>();
    if (row.replaced) {
      const moment = new Date(time(row.replaced.at));
      const seen = partsInEffect(parts(row.replaced.parts), moment);
      for (const part of partsStandingIn(infos, seen, moment)) {
        early.add(part.id);
      }
    }
    const told = partToTell(infos, now);

    expect({
      inEffect: partInEffect(infos, now, early)?.id ?? null,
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
