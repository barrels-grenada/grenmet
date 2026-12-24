import { expect, it } from "vitest";
import table from "../../../../../../packages/gms/src/awkward-moments.cases.json" with {
  type: "json",
};
import { observationTime } from "./eregister-time";

const now = new Date("2026-10-12T21:30:00Z");

// The same table as apps/api/fastapi/tests/test_eregister_awkward_moments.py, so the
// form and the register agree on what an hour typed at such a moment means.
it.each(table.cases)("$name", ({ now: clock, day, hour, observedAt }) => {
  expect(observationTime(day, hour, new Date(clock))).toEqual(
    new Date(observedAt)
  );
});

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
  // Typed early: the coming hour, also in a month that the last one has no day for.
  ["2026-12-31T22:55:00Z", "01", "00", "2027-01-01T00"],
  ["2026-12-30T22:59:00Z", "31", "00", "2026-12-31T00"],
  ["2026-12-15T22:55:00Z", "16", "00", "2026-12-16T00"],
  ["2027-02-28T22:55:00Z", "01", "00", "2027-03-01T00"],
  ["2028-02-28T22:55:00Z", "29", "00", "2028-02-29T00"],
  ["2028-02-29T22:55:00Z", "01", "00", "2028-03-01T00"],
  // Twelve hours ahead and no more, over the end of a month and within a day.
  ["2026-12-31T12:01:00Z", "01", "00", "2027-01-01T00"],
  ["2026-12-31T12:00:00Z", "01", "00", "2027-01-01T00"],
  ["2026-12-31T11:59:00Z", "01", "00", "2026-12-01T00"],
  ["2026-12-15T06:01:00Z", "15", "18", "2026-12-15T18"],
  ["2026-12-15T05:59:00Z", "15", "18", "2026-11-15T18"],
  // A missed hour stays in the past: of yesterday, and of the month before.
  ["2026-12-16T02:00:00Z", "15", "23", "2026-12-15T23"],
  ["2026-12-16T23:30:00Z", "15", "00", "2026-12-15T00"],
  ["2027-01-01T13:00:00Z", "31", "12", "2026-12-31T12"],
  ["2027-01-03T08:00:00Z", "31", "23", "2026-12-31T23"],
  ["2027-03-03T08:00:00Z", "28", "23", "2027-02-28T23"],
  // A day that this month lacks is of the month before, not the first of the next.
  ["2027-02-28T20:00:00Z", "29", "06", "2027-01-29T06"],
  ["2027-02-28T23:50:00Z", "31", "00", "2027-01-31T00"],
  ["2027-04-30T20:00:00Z", "31", "06", "2027-03-31T06"],
])("at %s takes %s %s for %s", (clock, day, hour, expected) => {
  expect(observationTime(day, hour, new Date(clock)).toISOString()).toBe(
    `${expected}:00:00.000Z`
  );
});

// The register compares the day typed with the date and refuses another one.
it.each([
  ["2027-03-01T08:00:00Z", "29", "06"],
  ["2027-03-01T08:00:00Z", "31", "06"],
  ["2026-10-12T21:30:00Z", "32", "06"],
])("at %s has no date for day %s", (clock, day, hour) => {
  const date = observationTime(day, hour, new Date(clock));
  expect(date.getUTCDate()).not.toBe(Number(day));
});

it("falls back to the current UTC hour when day or hour is blank", () => {
  expect(observationTime("", "06", now).toISOString()).toBe(
    "2026-10-12T21:00:00.000Z"
  );
  expect(observationTime("12", undefined, now).toISOString()).toBe(
    "2026-10-12T21:00:00.000Z"
  );
});
