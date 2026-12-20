import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  GuidanceApiError,
  getCatalogue,
  getLatestTafs,
  getMeteogram,
} from "@/lib/api";
import { loadOverview } from "@/lib/load-overview";

vi.mock("server-only", () => ({}));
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
    getLatestTafs: vi.fn(),
    getMeteogram: vi.fn(),
  };
});

const NO_RUN = /No model run/u;
const NOW = Date.UTC(2026, 11, 19, 14);
const times = [0, 1, 2].map((h) => new Date(NOW + h * 3_600_000).toISOString());
const zeros = [0, 0, 0];
const meteogram = {
  attribution: "attr",
  label: "ECMWF IFS",
  point: { name: "MBIA" },
  run_time: times[0],
  series: {
    cloud_cover_pct: zeros,
    mslp_hpa: zeros,
    precipitation_mm: zeros,
    temperature_c: zeros,
    valid_times: times,
    wind_direction_deg: zeros,
    wind_gust_ms: zeros,
    wind_speed_ms: [7, 7, 7],
  },
};

beforeEach(() => {
  vi.mocked(getCatalogue).mockReset();
  vi.mocked(getMeteogram).mockReset();
  vi.mocked(getLatestTafs).mockReset();
  vi.mocked(getCatalogue).mockResolvedValue({
    disclaimer: "d",
    enabled: true,
    models: [{ key: "ecmwf-ifs", label: "ECMWF IFS" }],
    points: [
      { key: "lauriston", latitude: 1, longitude: 1, name: "L" },
      { key: "mbia", latitude: 1, longitude: 1, name: "MBIA" },
    ],
  } as never);
});

describe("loadOverview", () => {
  it("loads the airport run and the TAFs", async () => {
    vi.mocked(getMeteogram).mockResolvedValue(meteogram as never);
    vi.mocked(getLatestTafs).mockResolvedValue({ data: [] } as never);
    const result = await loadOverview("t", "org", NOW);
    expect(getMeteogram).toHaveBeenCalledWith("t", "org", "mbia", "ecmwf-ifs");
    expect(result.run?.label).toBe("ECMWF IFS");
    expect(result.summary?.hours).toHaveLength(3);
    expect(result.tafs).toEqual([]);
  });

  it("turns a 404 run into a note and a failed TAF call into null", async () => {
    vi.mocked(getMeteogram).mockRejectedValue(new GuidanceApiError(404, "x"));
    vi.mocked(getLatestTafs).mockRejectedValue(new GuidanceApiError(500, "x"));
    const result = await loadOverview("t", "org", NOW);
    expect(result.run).toBeNull();
    expect(result.guidanceNote).toMatch(NO_RUN);
    expect(result.tafs).toBeNull();
  });

  it("rethrows errors that are not API errors", async () => {
    vi.mocked(getMeteogram).mockRejectedValue(new TypeError("boom"));
    vi.mocked(getLatestTafs).mockResolvedValue({ data: [] } as never);
    await expect(loadOverview("t", "org", NOW)).rejects.toThrow("boom");
  });
});
