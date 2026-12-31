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

  it("drops a key nobody knows, so a link cannot write on the page", () => {
    for (const key of ["", null, "nope", "Your bank", "constructor", "<b>"]) {
      expect(joinApp(key)).toBeNull();
    }
  });
});
