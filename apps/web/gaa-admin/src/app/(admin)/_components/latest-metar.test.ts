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
    ...overrides,
  } as RegisterObservationRead;
}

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
  it("takes the newest TGPY METAR and ignores other aerodromes and kinds", () => {
    const latest = pickLatestMetar(
      [
        obs({ observed_at: "2026-12-19T08:00:00Z", raw_tac: "OLD" }),
        obs({ observed_at: "2026-12-19T10:00:00Z" }),
        obs({ aerodrome_icao: "TTPP", observed_at: "2026-12-19T11:00:00Z" }),
        obs({ kind: "SPECI", observed_at: "2026-12-19T11:30:00Z" }),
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
