import { describe, expect, it } from "vitest";
import { joinApp } from "./join-app-name";

describe("joinApp", () => {
  it.each([
    "shopkeeper",
    "carpark",
    "salesbus",
    "janitor",
    "bus",
    "ticketing",
    "hr",
    "cap",
    "gmsdash",
    "events",
    "ops",
    "gaa-admin",
  ])("names %s, which links here", (key) => {
    expect(joinApp(key)?.key).toBe(key);
    expect(joinApp(key)?.name).toBeTruthy();
  });

  it("marks the staff apps, which joining does not open", () => {
    for (const key of ["cap", "gaa-admin", "hr", "ops"]) {
      expect(joinApp(key)?.staff).toBe(true);
    }
    expect(joinApp("shopkeeper")?.staff).toBe(false);
  });

  it("says what else the warning desk and Operations need", () => {
    expect(joinApp("cap")?.note).toContain("warning role");
    expect(joinApp("ops")?.note).toContain("role in the organisation");
    expect(joinApp("hr")?.note).toBeNull();
  });

  it("drops a key nobody knows, so a link cannot write on the page", () => {
    for (const key of ["", null, "nope", "Your bank", "constructor", "<b>"]) {
      expect(joinApp(key)).toBeNull();
    }
  });
});
