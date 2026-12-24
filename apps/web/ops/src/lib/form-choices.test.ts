import { describe, expect, it } from "vitest";
import { incidentAirports } from "@/lib/form-choices";

const log = (name: string, airport: string | null) => ({ airport, name });

describe("incidentAirports", () => {
  it("knows the airport only when every open log names the same one", () => {
    expect(
      incidentAirports([log("Duty", "TGPY"), log("Tower", "TGPY")])?.known
    ).toEqual({ code: "TGPY", from: "Duty, Tower" });
    for (const other of ["TGPZ", null]) {
      const found = incidentAirports([log("Duty", "TGPY"), log("Two", other)]);
      expect(found?.known).toBeNull();
      expect(found?.options.map(({ code }) => code)).toEqual(["TGPY", "TGPZ"]);
    }
  });

  it("offers an airport abroad that a log names, and nothing without one", () => {
    expect(incidentAirports([log("Abroad", "TBPB")])?.options).toHaveLength(3);
    expect(incidentAirports([log("Office", null)])).toBeNull();
    expect(incidentAirports([])).toBeNull();
  });
});
