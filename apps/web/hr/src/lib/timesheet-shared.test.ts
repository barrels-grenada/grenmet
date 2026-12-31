import { expect, it } from "vitest";
import {
  checkLines,
  monthsOf,
  periodProblem,
  plannedLine,
} from "@/lib/timesheet-shared";

const PERIOD = { from: "2026-12-27", to: "2027-01-02" };
const line = (values: object = {}) => ({
  breakHours: "0.5",
  date: "2026-12-28",
  remarks: "",
  worked: "8",
  ...values,
});
const entry = (values: object = {}) =>
  ({
    entry_date: "2026-12-28",
    roster_assignment_id: "a",
    roster_hours: "8.50",
    shift_code: "M",
    shift_label: "Morning",
    ...values,
  }) as never;

it("starts from the planned hours, and from none on approved leave", () => {
  expect(plannedLine(entry())).toMatchObject({
    planned: "8.5",
    remarks: "",
    worked: "8.5",
  });
  expect(
    plannedLine(entry({ availability: "LEAVE", holiday_name: "Boxing Day" }))
  ).toMatchObject({
    planned: "8.5",
    remarks: "Approved leave, Public holiday: Boxing Day",
    worked: "0",
  });
});

it("takes a period of a day to a month", () => {
  expect(periodProblem("2027-01-01", "2027-01-31")).toBeNull();
  expect(periodProblem("2027-01-01", "2027-01-01")).toBeNull();
  for (const [from, to] of [
    ["2027-01-01", "2027-02-01"],
    ["2027-01-02", "2027-01-01"],
    ["", "2027-01-01"],
  ] as const) {
    expect(periodProblem(from, to)).not.toBeNull();
  }
  expect(monthsOf(PERIOD.from, PERIOD.to)).toEqual(["2026-12", "2027-01"]);
});

it("checks every line and reads a decimal comma", () => {
  expect(checkLines([line({ worked: "7,5" })], PERIOD)).toEqual({
    lines: [line({ worked: "7.5" })],
    ok: true,
  });
  for (const lines of [
    [],
    [line({ date: "" })],
    [line({ date: "2027-01-03" })],
    [line(), line()],
    [line({ worked: "25" })],
    [line({ worked: "eight" })],
    [line({ breakHours: "9" })],
    [line({ remarks: "x".repeat(501) })],
  ]) {
    expect(checkLines(lines, PERIOD).ok).toBe(false);
  }
});
