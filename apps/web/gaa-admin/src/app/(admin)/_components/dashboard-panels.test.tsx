import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const loadLatestMetar = vi.fn();
vi.mock("./home-loaders", () => ({
  loadLatestMetar: () => loadLatestMetar(),
}));

const mocks = vi.hoisted(() => ({ on: new Set<string>() }));
vi.mock("@/lib/switched-on", () => ({ switchedOn: async () => mocks.on }));
vi.mock("./shift-loaders", () => ({
  loadTafIssueTime: async () => "undecided",
}));

import { MetarPanel } from "./metar-panel";
import { NextIssuesPanel } from "./next-issues-panel";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-19T10:22:00Z"));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  loadLatestMetar.mockReset();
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
