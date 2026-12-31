import type { RegisterObservationRead } from "@barrelsgd/api-client";
import { describe, expect, it } from "vitest";
import { decodeMetar, pickLatestMetar } from "./latest-metar";

function obs(
  overrides: Partial<RegisterObservationRead>
): RegisterObservationRead {
  return {
    aerodrome_icao: "TGPY",
    kind: "METAR",
    observed_at: "2026-12-19T10:00:00Z",
    raw_tac: "METAR TGPY 191000Z 08014KT 9999 FEW020 29/23 Q1014 NOSIG=",
    state: "accepted",
    ...overrides,
  } as RegisterObservationRead;
}

const TYPED = "METAR TGPY 191100Z 09010KT 9999 FEW018 30/23 Q1013=";

function synop(
  body: Record<string, unknown>,
  overrides: Partial<RegisterObservationRead> = {}
): RegisterObservationRead {
  return obs({
    body,
    kind: "SYNOP",
    observed_at: "2026-12-19T11:00:00Z",
    raw_tac: null,
    ...overrides,
  });
}

describe("pickLatestMetar, the register rule", () => {
  it("takes the METAR typed in a SYNOP row, flat or under workbook", () => {
    for (const body of [
      { metar_text: TYPED },
      { workbook: { metar_text: TYPED } },
    ]) {
      expect(pickLatestMetar([obs({}), synop(body)], "TGPY")?.raw).toBe(TYPED);
    }
  });

  it("ignores a SYNOP with no typed text, or text that is not text", () => {
    const latest = pickLatestMetar(
      [
        synop({ metar_text: "  " }, { raw_tac: "AAXX 19114 78958" }),
        synop({ metar_text: 42 }),
        synop({ workbook: {}, metar_text: TYPED }),
        obs({}),
      ],
      "TGPY"
    );
    expect(latest?.observedAt).toBe("2026-12-19T10:00:00Z");
  });

  it("takes a SPECI, and only accepted rows", () => {
    const latest = pickLatestMetar(
      [
        obs({ kind: "SPECI", observed_at: "2026-12-19T10:30:00Z" }),
        synop({ metar_text: TYPED }, { state: "draft" }),
      ],
      "TGPY"
    );
    expect(latest?.observedAt).toBe("2026-12-19T10:30:00Z");
  });

  it("skips an original that has a correction, unless that was rejected", () => {
    const original = obs({ id: "a", observed_at: "2026-12-19T10:00:00Z" });
    const older = obs({ id: "old", observed_at: "2026-12-19T09:00:00Z" });
    const correction = obs({ id: "b", state: "draft", supersedes_id: "a" });

    expect(
      pickLatestMetar([correction, original, older], "TGPY")?.observedAt
    ).toBe("2026-12-19T09:00:00Z");
    expect(
      pickLatestMetar(
        [{ ...correction, state: "rejected" }, original, older],
        "TGPY"
      )?.observedAt
    ).toBe("2026-12-19T10:00:00Z");
  });

  it("never shows a time more than 15 minutes ahead as current", () => {
    const now = new Date("2026-12-19T10:00:00Z");
    const latest = pickLatestMetar(
      [obs({ observed_at: "2026-12-19T18:00:00Z" }), obs({})],
      "TGPY",
      now
    );
    expect(latest?.observedAt).toBe("2026-12-19T10:00:00Z");
  });
});

describe("decodeMetar", () => {
  it("reads wind, temperature and QNH", () => {
    expect(
      decodeMetar("METAR TGPY 191000Z 08014KT 9999 FEW020 29/23 Q1014 NOSIG=")
    ).toEqual({ qnh: "1014", temperature: "29 °C", wind: "080° 14 kt" });
  });

  it("handles gusts, variable wind, negative temperature and inHg", () => {
    expect(decodeMetar("VRB03G15KT M02/M05 A2992")).toEqual({
      qnh: "29.92 inHg",
      temperature: "-2 °C",
      wind: "VRB 3 G15 kt",
    });
  });

  it("returns null for fields the report lacks instead of guessing", () => {
    expect(decodeMetar("METAR TGPY 191000Z NIL=")).toEqual({
      qnh: null,
      temperature: null,
      wind: null,
    });
  });
});

describe("pickLatestMetar", () => {
  it("takes the newest TGPY METAR and ignores other aerodromes", () => {
    const latest = pickLatestMetar(
      [
        obs({ observed_at: "2026-12-19T08:00:00Z", raw_tac: "OLD" }),
        obs({ observed_at: "2026-12-19T10:00:00Z" }),
        obs({
          aerodrome_icao: "TTPP",
          observed_at: "2026-12-19T11:00:00Z",
          station_id: "78970",
        }),
      ],
      "TGPY"
    );
    expect(latest?.observedAt).toBe("2026-12-19T10:00:00Z");
    expect(latest?.wind).toBe("080° 14 kt");
  });

  it("returns null when there is no coded text", () => {
    expect(pickLatestMetar([obs({ raw_tac: " " })], "TGPY")).toBeNull();
    expect(pickLatestMetar([], "TGPY")).toBeNull();
  });
});
