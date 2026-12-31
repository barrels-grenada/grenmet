import { expect, it } from "vitest";
import {
  daysBetween,
  fieldMoment,
  isDay,
  localField,
  weekOf,
} from "@/lib/grenada-week";

it("takes only real calendar days", () => {
  expect(isDay("2028-02-29")).toBe(true);
  for (const value of ["2027-02-29", "2027-2-1", "x", "", undefined, ["a"]]) {
    expect(isDay(value)).toBe(false);
  }
});

it("counts a week from Sunday, over the new year too", () => {
  expect(weekOf("2026-12-27")).toEqual({
    from: "2026-12-27",
    to: "2027-01-02",
  });
  expect(weekOf("2027-01-02")).toEqual({
    from: "2026-12-27",
    to: "2027-01-02",
  });
  expect(daysBetween("2026-12-27", "2027-01-02")).toBe(7);
});

it("reads and writes field values in Grenada time", () => {
  expect(localField("2026-12-31T02:15:00Z")).toBe("2026-12-30T22:15");
  expect(localField("2026-12-31T04:00:00Z")).toBe("2026-12-31T00:00");
  expect(localField(null)).toBe("");
  expect(fieldMoment("2026-12-30T22:15")).toBe("2026-12-30T22:15:00-04:00");
  for (const value of ["", "2026-12-30", "2026-13-30T22:15", "now"]) {
    expect(fieldMoment(value)).toBeNull();
  }
});
