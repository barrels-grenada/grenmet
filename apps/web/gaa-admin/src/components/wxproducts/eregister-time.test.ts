import { expect, it } from "vitest";
import { observationTime } from "./eregister-time";

const now = new Date("2026-10-12T21:30:00Z");

it("uses the keyed day and hour in the current UTC month", () => {
  expect(observationTime("10", "06", now).toISOString()).toBe(
    "2026-10-10T06:00:00.000Z"
  );
});

it("moves a day that is still ahead into the previous month", () => {
  expect(observationTime("30", "12", now).toISOString()).toBe(
    "2026-09-30T12:00:00.000Z"
  );
});

it.each([
  // At the end of a month the coming 00 UTC hour is on day 01 of the next one.
  ["2027-01-31T23:50:00Z", "01", "00", "2027-02-01T00"],
  ["2027-01-31T23:00:00Z", "01", "00", "2027-02-01T00"],
  ["2026-12-31T23:50:00Z", "01", "00", "2027-01-01T00"],
  ["2027-02-28T23:50:00Z", "01", "00", "2027-03-01T00"],
  ["2028-02-28T23:50:00Z", "29", "00", "2028-02-29T00"],
  ["2028-02-29T23:50:00Z", "01", "00", "2028-03-01T00"],
  // The hour that is still going on, and the same hours looked at after midnight.
  ["2026-12-31T23:50:00Z", "31", "23", "2026-12-31T23"],
  ["2027-01-01T00:05:00Z", "01", "00", "2027-01-01T00"],
  ["2027-01-01T00:05:00Z", "31", "23", "2026-12-31T23"],
  // An ordinary change of the day.
  ["2026-10-12T23:50:00Z", "13", "00", "2026-10-13T00"],
  // More than an hour ahead is the past month, as on any other day.
  ["2026-12-31T22:59:00Z", "01", "00", "2026-12-01T00"],
])("at %s takes %s %s for %s", (clock, day, hour, expected) => {
  expect(observationTime(day, hour, new Date(clock)).toISOString()).toBe(
    `${expected}:00:00.000Z`
  );
});

it("falls back to the current UTC hour when day or hour is blank", () => {
  expect(observationTime("", "06", now).toISOString()).toBe(
    "2026-10-12T21:00:00.000Z"
  );
  expect(observationTime("12", undefined, now).toISOString()).toBe(
    "2026-10-12T21:00:00.000Z"
  );
});
