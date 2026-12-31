import { expect, it } from "vitest";
import { nextMonth, rosterMonth, rosterMonths } from "@/lib/roster-month";

it("knows the last day of a month, also in a leap year", () => {
  expect(rosterMonth("2028-02")).toMatchObject({
    end: "2028-02-29",
    label: "February 2028",
    start: "2028-02-01",
  });
  expect(rosterMonth("2026-12")?.end).toBe("2026-12-31");
});

it("refuses what is not a month", () => {
  for (const value of ["", "2026-13", "2026-1", "2026-12-01", "abc"]) {
    expect(rosterMonth(value)).toBeNull();
  }
});

it("offers three months back to a year ahead, over the new year", () => {
  const months = rosterMonths("2026-12-31").map((item) => item.value);
  expect(months).toHaveLength(16);
  expect(months[0]).toBe("2026-09");
  expect(months.at(-1)).toBe("2027-12");
  expect(nextMonth("2026-12-31")).toBe("2027-01");
});
