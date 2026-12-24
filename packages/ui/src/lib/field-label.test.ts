import { describe, expect, it } from "vitest";
import { fieldLabel } from "./field-label";

describe("fieldLabel", () => {
  it.each([
    [["body", "feed_limit"], "Feed limit"],
    [["body", "department_id"], "Department"],
    [["body", "absence_start_time"], "Absence from"],
    [["body", "entries", 1, "arrival_time"], "Arrival time (entry 2)"],
    [["areas", 1, "geocodes", 0, "value"], "Value (area 2, geocode 1)"],
    [["offices_to_tell", 1, "name"], "Name (office 2)"],
    [["categories", 0], "Categories (number 1)"],
  ])("says %j as %s", (place, words) => {
    const labels = { absence_start_time: "Absence from" };
    expect(fieldLabel(place, labels)?.label).toBe(words);
  });

  it.each([[["body"]], [[]], [undefined], ["body"]])(
    "gives nothing for %j, a problem of the whole request",
    (place) => {
      expect(fieldLabel(place)).toBeNull();
    }
  );
});
