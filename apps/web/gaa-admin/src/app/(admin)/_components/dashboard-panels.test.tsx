import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const loadLatestMetar = vi.fn();
vi.mock("./home-loaders", () => ({
  loadLatestMetar: () => loadLatestMetar(),
}));

const mocks = vi.hoisted(() => ({
  on: new Set<string>(),
  reports: vi.fn(),
  settings: {} as Record<string, unknown>,
}));
vi.mock("@/lib/switched-on", () => ({ switchedOn: async () => mocks.on }));
vi.mock("./shift-loaders", () => ({
  loadSentReports: mocks.reports,
  readShiftSettings: async () => mocks.settings,
}));

import { MetarPanel } from "./metar-panel";
import { NextIssuesPanel } from "./next-issues-panel";

beforeEach(() => {
  vi.useFakeTimers();
  mocks.reports.mockResolvedValue({ message: "no", ok: false });
  vi.setSystemTime(new Date("2026-12-19T10:22:00Z"));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  loadLatestMetar.mockReset();
  mocks.reports.mockReset();
});

describe("NextIssuesPanel", () => {
  it("shows five deadlines with the clock and tints the one due", async () => {
    mocks.on = new Set();
    render(await NextIssuesPanel());
    expect(screen.getByText("10:22Z · 06:22 AST")).toBeTruthy();
    expect(screen.getAllByRole("listitem")).toHaveLength(5);
    expect(screen.getAllByText("Due in 38 min")).toHaveLength(2);
    expect(screen.getByText("TAF TGPY 1918/2018")).toBeTruthy();
    expect(screen.getByText("16:00Z")).toBeTruthy();
  });

  it("keeps a TAF until one hour before while no issue time is chosen", async () => {
    mocks.on = new Set(["met-shift-page"]);
    mocks.settings = {
      data: { shiftDuties: null, tafIssueTime: "undecided" },
      ok: true,
    };
    vi.setSystemTime(new Date("2026-12-19T15:30:00Z"));
    render(await NextIssuesPanel());
    expect(screen.getByText("17:00Z")).toBeTruthy();
    expect(screen.getByText("From 16:00Z")).toBeTruthy();
    cleanup();
    vi.setSystemTime(new Date("2026-12-19T16:30:00Z"));
    render(await NextIssuesPanel());
    expect(screen.getByText("TAF TGPY 1918/2018")).toBeTruthy();
  });
});

it("no longer lists a TAF that was seen outside or recorded as sent", async () => {
  mocks.on = new Set(["met-shift-page"]);
  mocks.settings = {
    data: { shiftDuties: null, tafIssueTime: "undecided" },
    ok: true,
  };
  vi.setSystemTime(new Date("2026-12-19T16:30:00Z"));
  const reports = (found: object[], sent: object[]) =>
    mocks.reports.mockResolvedValue({
      data: {
        can_record: false,
        found,
        metar_answered: [],
        sent,
        taf_answered: [],
      },
      ok: true,
    });
  const taf = { for_at: "2026-12-19T18:00:00Z", id: "avs_1", kind: "TAF" };
  const TITLE = "TAF TGPY 1918/2018";
  reports([], []);
  render(await NextIssuesPanel());
  expect(screen.getByText(TITLE)).toBeTruthy();
  cleanup();
  reports(
    [
      {
        ...taf,
        found_at: "2026-12-19T16:16:00Z",
        received_at: null,
        text: "TAF TGPY",
        unreadable: null,
      },
    ],
    []
  );
  render(await NextIssuesPanel());
  expect(screen.queryByText(TITLE)).toBeNull();
  expect(screen.getByText("TAF TGPY 2000/2024")).toBeTruthy();
  cleanup();
  reports(
    [],
    [
      {
        ...taf,
        channel: "edis",
        replaces_id: null,
        sent_at: "2026-12-19T16:20:00Z",
      },
    ]
  );
  render(await NextIssuesPanel());
  expect(screen.queryByText(TITLE)).toBeNull();
});

it("lists the forecasts at the times that the office saved", async () => {
  mocks.on = new Set(["met-shift-page"]);
  mocks.settings = {
    data: {
      shiftDuties: [
        { kind: "morning", shift: "morning", time: "08:30" },
        {
          kind: "evening",
          season_from: "06-01",
          season_to: "11-30",
          shift: "evening",
          time: "08:45",
        },
      ],
      tafIssueTime: "undecided",
    },
    ok: true,
  };
  render(await NextIssuesPanel());
  expect(screen.getByText("08:30 AST")).toBeTruthy();
  expect(screen.queryByText("Midday Forecast")).toBeNull();
  // Out of its season.
  expect(screen.queryByText("08:45 AST")).toBeNull();
});

it("says that the times are the usual ones when the saved ones cannot be read", async () => {
  mocks.on = new Set(["met-shift-page"]);
  mocks.settings = { message: "Could not read them.", ok: false };
  render(await NextIssuesPanel());
  expect(
    screen.getByText("Could not read them. These are the usual times.")
  ).toBeTruthy();
});

describe("MetarPanel", () => {
  it("renders the coded report and its decoded figures", async () => {
    loadLatestMetar.mockResolvedValue({
      data: [
        {
          aerodrome_icao: "TGPY",
          kind: "METAR",
          observed_at: "2026-12-19T10:00:00Z",
          raw_tac: "METAR TGPY 191000Z 08014KT 9999 29/23 Q1014=",
          state: "accepted",
        },
      ],
      ok: true,
    });
    render(await MetarPanel({}));
    expect(
      screen.getByText("METAR TGPY 191000Z 08014KT 9999 29/23 Q1014=")
    ).toBeTruthy();
    expect(screen.getByText("080° 14 kt")).toBeTruthy();
    expect(screen.getByText("1014")).toBeTruthy();
  });

  it("says so when the register cannot be read", async () => {
    loadLatestMetar.mockResolvedValue({
      message: "METAR register unavailable",
      ok: false,
    });
    render(await MetarPanel({}));
    expect(screen.getByText("METAR register unavailable")).toBeTruthy();
  });

  it("says so when the register holds no METAR", async () => {
    loadLatestMetar.mockResolvedValue({ data: [], ok: true });
    render(await MetarPanel({}));
    expect(
      screen.getByText("No accepted METAR in the latest register entries.")
    ).toBeTruthy();
  });
});
