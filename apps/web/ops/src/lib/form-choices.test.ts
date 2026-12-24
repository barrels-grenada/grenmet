import { describe, expect, it } from "vitest";
import {
  categoryChoices,
  categoryNames,
  incidentAirports,
  usedPlaces,
} from "@/lib/form-choices";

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

describe("categoryChoices", () => {
  it("names a category with its parents and leaves archived ones out", () => {
    const category = (
      id: string,
      parent_id: string | null,
      archived = false
    ) => ({
      archived_at: archived ? "2026-12-01T00:00:00Z" : null,
      id,
      name: id.toUpperCase(),
      parent_id,
    });
    expect(
      categoryChoices([
        category("b", "a"),
        category("a", null),
        category("old", null, true),
        category("under", "old"),
      ])
    ).toEqual([
      { id: "a", name: "A" },
      { id: "b", name: "A / B" },
    ]);
  });
});

describe("categoryNames", () => {
  it("names every category with its parents, and survives a loop", () => {
    const names = categoryNames([
      { id: "a", name: "A", parent_id: null },
      { id: "b", name: "B", parent_id: "a" },
      { id: "x", name: "X", parent_id: "x" },
    ]);
    expect(names).toMatchObject({ a: "A", b: "A / B" });
    expect(names.x).toContain("X");
  });
});

describe("usedPlaces", () => {
  it("puts the most used first and never shows a private one", () => {
    const at = (location: string | null, hidden = false) => ({
      location,
      private: hidden,
    });
    expect(
      usedPlaces([
        at("Gate 1"),
        at("Stand 2"),
        at(" stand 2 "),
        at(null),
        at("Room 9", true),
      ])
    ).toEqual(["Stand 2", "Gate 1"]);
  });
});
