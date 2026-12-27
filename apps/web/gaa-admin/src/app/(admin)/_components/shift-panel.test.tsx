import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ShiftRecords } from "@/lib/shift/shift-status";

const mocks = vi.hoisted(() => ({
  catalogue: vi.fn(),
  on: new Set<string>(),
  records: vi.fn(),
}));
vi.mock("@/lib/switched-on", () => ({ switchedOn: async () => mocks.on }));
vi.mock("./shift-loaders", () => ({
  loadShiftCatalogue: mocks.catalogue,
  loadShiftRecords: mocks.records,
}));

vi.mock("@barrelsgd/auth", () => ({
  useSessionUser: () => ({
    email: "ann@example.test",
    full_name: "Ann",
    id: "account-ann",
  }),
}));
vi.mock("./sent-actions", () => ({ recordSent: vi.fn() }));

import { ShiftPanel } from "./shift-panel";

const NOBODY = /^No shift is at work now/u;
const EVENING = /^Evening shift, 14:00 to 22:15$/u;
const CONTACT = /call an instrument technician/u;
const LEFT_OPEN = /^Left open by the morning shift$/u;
const NO_HOURS = /^The shift hours are not in the roster/u;
const CATALOGUE = [
  ["M", "05:45:00", "14:00:00"],
  ["E", "14:00:00", "22:15:00"],
  ["N", "22:15:00", "06:00:00"],
].map(([code, start_time, end_time]) => ({
  code,
  end_time,
  is_active: true,
  start_time,
}));

const RECORDS: ShiftRecords = {
  observations: {
    data: [
      { hour: "2026-12-24T17:00:00Z", status: "missing" },
      { hour: "2026-12-24T19:00:00Z", status: "sent" },
      { hour: "2026-12-24T20:00:00Z", status: "pending" },
    ],
    ok: true,
  },
  products: {
    data: [
      {
        issuedAt: "2026-12-24T07:00",
        kind: "morning",
        publishedRevision: 1,
        revision: 1,
      },
      {
        issuedAt: "2026-12-24T18:00",
        kind: "evening",
        publishedRevision: null,
        revision: 1,
      },
    ],
    ok: true,
  },
  reports: { message: "Your account cannot read which were sent.", ok: false },
  tafIssueTime: "undecided",
  tafs: { message: "Your account cannot read the TAFs.", ok: false },
};

beforeEach(() => {
  mocks.on = new Set(["met-shift-page"]);
  vi.useFakeTimers();
  // 15:30 in Grenada, evening shift.
  vi.setSystemTime(new Date("2026-12-24T19:30:00Z"));
  mocks.catalogue.mockResolvedValue({ data: CATALOGUE, ok: true });
  mocks.records.mockResolvedValue(RECORDS);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const rowsOf = (name: RegExp) =>
  within(screen.getByRole("region", { name }))
    .getAllByRole("listitem")
    .map((row) => row.textContent);

it("is not there, and reads nothing, while its switch is off", async () => {
  mocks.on = new Set();
  mocks.records.mockClear();
  expect(await ShiftPanel({})).toBeNull();
  expect(mocks.records).not.toHaveBeenCalled();
});

it("shows what this shift owes and where each duty stands", async () => {
  render(await ShiftPanel({}));
  expect(rowsOf(EVENING)).toEqual([
    "18:00Evening ForecastDraft",
    "18:00TAF from 00Zby 19:00 at the latestNot recorded here",
    "15:00ObservationSentDone",
    "16:00ObservationNot started",
  ]);
  expect(
    screen.getByRole("link", { name: "Evening Forecast" }).getAttribute("href")
  ).toBe("/wxproducts/fcsts");
  expect(screen.getByText(CONTACT)).toBeTruthy();
});

it("keeps what the shift before left open", async () => {
  render(await ShiftPanel({}));
  expect(rowsOf(LEFT_OPEN)).toEqual([
    "12:00Midday ForecastLate",
    "13:00ObservationLate",
  ]);
});

it("says which records it could not read, and calls nothing late", async () => {
  mocks.records.mockResolvedValue({
    ...RECORDS,
    observations: { message: "Hours unavailable.", ok: false },
    products: { message: "Forecasts unavailable.", ok: false },
  });
  render(await ShiftPanel({}));
  expect(screen.getByText("Hours unavailable.")).toBeTruthy();
  expect(screen.getByText("Forecasts unavailable.")).toBeTruthy();
  expect(screen.getAllByText("Cannot tell").length).toBeGreaterThan(0);
  expect(screen.queryByText("Late")).toBeNull();
});

it.each([
  [{ message: "No shift list.", ok: false }, "No shift list."],
  [{ data: CATALOGUE.slice(1), ok: true }, NO_HOURS],
])("shows no shift without its hours in the roster", async (answer, text) => {
  mocks.catalogue.mockResolvedValue(answer);
  render(await ShiftPanel({}));
  expect(screen.getByText(text)).toBeTruthy();
  expect(screen.queryByRole("heading", { name: EVENING })).toBeNull();
  expect(screen.queryByText("Late")).toBeNull();
  expect(screen.queryByText(NOBODY)).toBeNull();
});

it("shows which reports were sent, and offers to record one", async () => {
  mocks.records.mockResolvedValue({
    ...RECORDS,
    reports: {
      data: {
        can_record: true,
        found: [
          {
            for_at: "2026-12-24T19:00:00Z",
            found_at: "2026-12-24T19:06:00Z",
            kind: "METAR",
            received_at: "2026-12-24T19:04:00Z",
            text: "METAR TGPY 241900Z",
            unreadable: null,
          },
        ],
        metar_answered: [
          { first: "2026-12-24T00:00:00Z", last: "2026-12-24T19:26:00Z" },
        ],
        sent: [],
        taf_answered: [
          { first: "2026-12-24T00:00:00Z", last: "2026-12-24T19:26:00Z" },
        ],
      },
      ok: true,
    } satisfies ShiftRecords["reports"],
  });
  render(await ShiftPanel({}));
  expect(rowsOf(EVENING)).toContain("15:00METAR 19ZArrived 15:04Sent");
  expect(rowsOf(LEFT_OPEN)).toContain("13:00METAR 17ZNot seen outsideLate");
  expect(rowsOf(LEFT_OPEN)).toContain("12:00TAF from 18ZNot seen outsideLate");
  const choice = screen.getByLabelText("Report");
  expect(within(choice).getAllByRole("option")[1]?.textContent).not.toBe(
    "METAR 19Z"
  );
});
