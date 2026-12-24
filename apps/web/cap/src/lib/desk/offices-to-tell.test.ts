import { describe, expect, it } from "vitest";
import { disseminationEntry } from "@/test/desk-dissemination.fixture";
import { officeStatuses } from "./offices-to-tell";

const TOWER = { channel: "phone", name: "Airport tower" } as const;

describe("officeStatuses", () => {
  it("gives the newest time an office was told, in any order of the entries", () => {
    const early = disseminationEntry({
      disseminated_at: "2026-12-21T18:30:00Z",
      recipient: "airport  TOWER ",
    });
    const late = disseminationEntry({
      disseminated_at: "2026-12-21T20:00:00Z",
      recipient: "Airport tower",
    });
    for (const entries of [
      [early, late],
      [late, early],
    ]) {
      expect(officeStatuses([TOWER], entries)).toEqual([
        { ...TOWER, toldAt: "2026-12-21T20:00:00Z" },
      ]);
    }
  });

  it("keeps an office open for an entry without a name or with another one", () => {
    const entries = [
      disseminationEntry({ recipient: null }),
      disseminationEntry({ recipient: "Airport tower, duty officer" }),
    ];
    expect(officeStatuses([TOWER], entries)[0]?.toldAt).toBeNull();
  });
});
