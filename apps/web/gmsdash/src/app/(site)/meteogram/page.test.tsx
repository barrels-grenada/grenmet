import type {
  GuidanceCatalogue,
  GuidanceOrganisationPublic,
  MeteogramPublic,
} from "@barrelsgd/api-client";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getCatalogue, getMeteogram, listMyOrganisations } from "@/lib/api";
import MeteogramPage from "./page";

const READ_AT = /^This page was read at /u;
const RUN_TIME = /run of Thu 31 Dec, 14:00/u;

const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/lib/api", () => {
  class GuidanceApiError extends Error {
    readonly status: number;
    constructor(status: number, detail: string) {
      super(detail);
      this.status = status;
    }
  }
  return {
    GuidanceApiError,
    getCatalogue: vi.fn(),
    getMeteogram: vi.fn(),
    listMyOrganisations: vi.fn(),
  };
});
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn().mockResolvedValue({ accessToken: "token" }),
}));

const HOUR = 3_600_000;
// 23:00 on 31 December in Grenada.
const START = Date.parse("2027-01-01T03:00:00Z");
const props = { searchParams: Promise.resolve({}) };

type Values = (number | null)[];

const POINT = { key: "mbia", latitude: 12, longitude: -61.79, name: "MBIA" };
const CATALOGUE: GuidanceCatalogue = {
  disclaimer: "d",
  enabled: true,
  models: [{ key: "ifs", label: "ECMWF IFS" }],
  points: [POINT],
};
const ORGANISATION: GuidanceOrganisationPublic = {
  entitled: true,
  id: "org-1",
  name: "Airline",
  request_status: null,
  role: "admin",
};

/** A run of `count` steps, `step` hours apart, with the given first values. */
function meteogram(
  count: number,
  step: number,
  over: Partial<Record<string, Values>> = {}
): MeteogramPublic {
  const series = (name: string, fill: number) =>
    Array.from({ length: count }, (_, i) => {
      const given = over[name]?.[i];
      return given === undefined ? fill : given;
    });
  return {
    attribution: "attr",
    disclaimer: "d",
    label: "ECMWF IFS",
    model: "ifs",
    point: POINT,
    run_time: "2026-12-31T18:00:00Z",
    series: {
      cloud_cover_pct: series("cloud", 10),
      mslp_hpa: series("mslp", 1014),
      precipitation_mm: series("rain", 1),
      temperature_c: series("temperature", 27),
      valid_times: Array.from({ length: count }, (_, i) =>
        new Date(START + i * step * HOUR).toISOString()
      ),
      wind_direction_deg: series("direction", 90),
      wind_gust_ms: series("gust", 9),
      wind_speed_ms: series("speed", 7),
    },
    units: {
      cloud_cover_pct: "%",
      mslp_hpa: "hPa",
      precipitation_mm: "mm",
      temperature_c: "degC",
      wind_direction_deg: "deg",
      wind_gust_ms: "m/s",
      wind_speed_ms: "m/s",
    },
  };
}

/** The cells of each body row of the values table. */
async function rows() {
  render(await MeteogramPage(props));
  return screen
    .getAllByRole("row")
    .slice(1)
    .map((row) => [...row.children].map((cell) => cell.textContent));
}

describe("meteogram page values table", () => {
  beforeEach(() => {
    vi.mocked(getMeteogram).mockReset();
    vi.mocked(listMyOrganisations).mockResolvedValue([ORGANISATION]);
    vi.mocked(getCatalogue).mockResolvedValue(CATALOGUE);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps an unsubmitted choice and focus when a new page arrives", async () => {
    vi.useFakeTimers();
    vi.mocked(getCatalogue).mockResolvedValue({
      ...CATALOGUE,
      models: [...CATALOGUE.models, { key: "gfs", label: "GFS" }],
    });
    vi.mocked(getMeteogram).mockResolvedValue(meteogram(3, 1));
    const { rerender } = render(await MeteogramPage(props));
    const picker = screen.getByRole("combobox", { name: "Model" });
    picker.focus();
    fireEvent.change(picker, { target: { value: "gfs" } });
    act(() => {
      vi.advanceTimersByTime(6 * 60_000);
    });
    expect(screen.getByText(READ_AT)).toBeInTheDocument();
    expect(router.refresh).not.toHaveBeenCalled();
    rerender(await MeteogramPage(props));
    expect(screen.queryByText(READ_AT)).toBeNull();
    expect(picker).toHaveFocus();
    expect(picker).toHaveValue("gfs");
  });

  it("says when it was read also with no stored run", async () => {
    vi.useFakeTimers();
    const api = await import("@/lib/api");
    vi.mocked(getMeteogram).mockRejectedValue(
      new api.GuidanceApiError(404, "none")
    );
    render(await MeteogramPage(props));
    act(() => {
      vi.advanceTimersByTime(6 * 60_000);
    });
    expect(screen.getByText(READ_AT)).toBeInTheDocument();
  });

  it("keeps zero apart from a missing value", async () => {
    vi.mocked(getMeteogram).mockResolvedValue(
      meteogram(2, 6, {
        direction: [0, null],
        rain: [0, null],
        speed: [0, null],
        temperature: [0, null],
      })
    );
    const [zero, missing] = await rows();
    expect(zero?.slice(1)).toEqual(["0°C", "0 m/s from N", "0 mm"]);
    expect(missing?.slice(1)).toEqual(["-", "-", "-"]);
  });

  it("names 360 as north and leaves out a missing direction", async () => {
    vi.mocked(getMeteogram).mockResolvedValue(
      meteogram(2, 6, { direction: [360, null] })
    );
    const [north, unknown] = await rows();
    expect(north?.[2]).toBe("7 m/s from N");
    expect(unknown?.[2]).toBe("7 m/s");
  });

  it("dates the rows and the run in Grenada time across new year", async () => {
    vi.mocked(getMeteogram).mockResolvedValue(meteogram(3, 1));
    const [first] = await rows();
    expect(first?.[0]).toBe("Thu 31 Dec, 23:00 (Grenada)");
    expect(screen.getByText(RUN_TIME)).toBeTruthy();
  });

  it.each([
    [1, 73, 12, "Fri 1 Jan, 05:00 (Grenada)"],
    [3, 24, 12, "Fri 1 Jan, 05:00 (Grenada)"],
    [6, 8, 8, "Fri 1 Jan, 05:00 (Grenada)"],
  ])(
    "lists %i-hourly steps about six hours apart",
    async (step, count, shown, secondTime) => {
      vi.mocked(getMeteogram).mockResolvedValue(meteogram(count, step));
      const table = await rows();
      expect(table).toHaveLength(shown);
      expect(table[1]?.[0]).toBe(secondTime);
    }
  );
});
