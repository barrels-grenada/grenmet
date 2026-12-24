import type { TidesResponse } from "@barrelsgd/api-client";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ fetch: vi.fn() }));

vi.mock("@/lib/env", () => ({
  env: { AUTH_API_URL: "http://api.example.test", AUTH_API_V1_STR: "/api/v1" },
}));
vi.mock("@/lib/almanac", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/almanac")>()),
  fetchPublicTides: mocks.fetch,
}));

import TidesPage from "./page";

const NOV_9 = /9 Nov/u;
const NOV_12 = /12 Nov/u;

const NOTE =
  "Predicted tides for Prickly Bay. Provisional, not for navigation.";

const PROVISIONAL_DATUM_RE =
  /measured from mean lower low water \(MLLW\), a provisional datum\./u;
const OWNER_RE = /owner/iu;
const TIDE_TOOL_RE = /tide tool/iu;

const INTERNAL_SOURCE = "Prickly Bay predicted tides (owner's tide tool)";

function tides(events: TidesResponse["events"]): TidesResponse {
  return { station: "pric", name: "Prickly Bay", events };
}

const TWO_DAYS = tides([
  {
    event_type: "LOW",
    time_utc: "2026-11-09T07:12:00Z",
    time_local: "2026-11-09T03:12:00-04:00",
    height_m_mllw: 0.2,
    timing_quality: "predicted",
  },
  {
    event_type: "HIGH",
    time_utc: "2026-11-09T13:26:00Z",
    time_local: "2026-11-09T09:26:00-04:00",
    height_m_mllw: 1.2,
    timing_quality: "predicted",
  },
  {
    event_type: "HIGH",
    time_utc: "2026-11-12T13:02:00Z",
    time_local: "2026-11-12T09:02:00-04:00",
    height_m_mllw: 1.1,
    timing_quality: "predicted",
  },
]);

async function renderPage() {
  render(await TidesPage());
}

beforeEach(() => {
  // Grenada is UTC-4 all year: 12:00 UTC on 9 Nov is 08:00 on the same day.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-09T12:00:00Z"));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  mocks.fetch.mockClear();
});

describe("marine tides page", () => {
  it("states the provisional note and lists each day's tides with heights", async () => {
    mocks.fetch.mockResolvedValue({ status: "ok", tides: TWO_DAYS });

    await renderPage();

    expect(screen.getByRole("note").textContent).toBe(NOTE);
    // From yesterday, for the turn before now, to seven days from today.
    expect(mocks.fetch).toHaveBeenCalledWith("2026-11-08", "2026-11-15");
    // The answer first: what the water does now and until when.
    expect(document.body.textContent).toContain("Rising until 9:26 a.m.");
    const week = screen.getByRole("heading", { name: NOV_9 }).parentElement;
    if (!week) throw new Error("no day around the 9 Nov heading");
    expect(week.textContent).toContain("Low");
    expect(week.textContent).toContain("3:12 a.m.");
    expect(week.textContent).toContain("High");
    expect(week.textContent).toContain("9:26 a.m.");
    // Heights are metres, with feet in the imperial rendering.
    for (const height of ["1.2 m", "0.2 m", "3.9 ft"])
      expect(week.textContent).toContain(height);
    expect(screen.getByRole("heading", { name: NOV_12 })).toBeTruthy();
    expect(
      screen.queryByText("No predictions available for these dates.")
    ).toBeNull();
  });

  it("describes the heights datum in public words and never shows the internal source label", async () => {
    mocks.fetch.mockResolvedValue({
      status: "ok",
      tides: { ...TWO_DAYS, source_label: INTERNAL_SOURCE },
    });

    await renderPage();

    expect(screen.getByText(PROVISIONAL_DATUM_RE)).toBeTruthy();
    expect(screen.queryByText(OWNER_RE)).toBeNull();
    expect(screen.queryByText(TIDE_TOOL_RE)).toBeNull();
    expect(document.body.textContent).not.toContain(INTERNAL_SOURCE);
  });

  it("keeps the section and says there are no predictions when the window is empty", async () => {
    mocks.fetch.mockResolvedValue({ status: "ok", tides: tides([]) });

    await renderPage();

    expect(
      screen.getByRole("heading", { name: "Next seven days" })
    ).toBeTruthy();
    expect(screen.getByRole("note").textContent).toBe(NOTE);
    expect(
      screen.getByText("No predictions available for these dates.")
    ).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("says the predictions cannot be retrieved, never that there are none", async () => {
    mocks.fetch.mockResolvedValue({ status: "unavailable" });

    await renderPage();

    expect(screen.getByRole("note").textContent).toBe(NOTE);
    expect(screen.getByRole("status").textContent).toBe(
      "Tide predictions cannot be retrieved right now. Check again later."
    );
    expect(
      screen.queryByText("No predictions available for these dates.")
    ).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
  });
});
