import { beforeEach, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";
import {
  GuidanceApiError,
  getCatalogue,
  getLatestMetar,
  getLatestTafs,
  getMeteogram,
  getWarnings,
} from "@/lib/api";
import { loadOverview } from "@/lib/load-overview";
import { reportError } from "@/lib/report-error";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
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
    getLatestMetar: vi.fn(),
    getLatestTafs: vi.fn(),
    getMeteogram: vi.fn(),
    getWarnings: vi.fn(),
  };
});

const NO_RUN = /No model run/u;
const NOT_LOADED = /could not be loaded/u;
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
  vi.mocked(getLatestMetar).mockReset();
  vi.mocked(getWarnings).mockReset();
  vi.mocked(reportError).mockReset();
  vi.mocked(getLatestMetar).mockResolvedValue({ metar: null });
  vi.mocked(getWarnings).mockResolvedValue({ data: [] });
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

  it("loads the METAR and warnings, and fails each on its own", async () => {
    vi.mocked(getMeteogram).mockResolvedValue(meteogram as never);
    vi.mocked(getLatestTafs).mockResolvedValue({ data: [] } as never);
    vi.mocked(getLatestMetar).mockResolvedValue({
      metar: { icao: "TGPY" },
    } as never);
    vi.mocked(getWarnings).mockRejectedValue(new GuidanceApiError(502, "x"));
    const result = await loadOverview("t", "org", NOW);
    expect(getLatestMetar).toHaveBeenCalledWith("t", "org");
    expect(result.metar?.metar?.icao).toBe("TGPY");
    expect(result.warnings).toBeNull();
    expect(result.now).toBe(NOW);
    vi.mocked(getLatestMetar).mockRejectedValue(new GuidanceApiError(403, "x"));
    vi.mocked(getWarnings).mockResolvedValue({ data: [] });
    const failed = await loadOverview("t", "org", NOW);
    expect(failed.metar).toBeNull();
    expect(failed.warnings).toEqual([]);
  });

  it("keeps every other section when one times out or fails to parse", async () => {
    vi.mocked(getMeteogram).mockResolvedValue(meteogram as never);
    vi.mocked(getLatestTafs).mockResolvedValue({ data: [] } as never);
    vi.mocked(getLatestMetar).mockRejectedValue(
      new DOMException("signal timed out", "TimeoutError")
    );
    vi.mocked(getWarnings).mockRejectedValue(new ZodError([]));
    const result = await loadOverview("t", "org", NOW);
    expect(result.metar).toBeNull();
    expect(result.warnings).toBeNull();
    expect(result.tafs).toEqual([]);
    expect(result.summary?.hours).toHaveLength(3);
    expect(reportError).toHaveBeenCalledWith(
      expect.any(DOMException),
      "gmsdash-overview-metar"
    );
    expect(reportError).toHaveBeenCalledWith(
      expect.any(ZodError),
      "gmsdash-overview-warnings"
    );
  });

  it("turns an unexpected model-guidance error into a note, not a crash", async () => {
    vi.mocked(getMeteogram).mockRejectedValue(new TypeError("boom"));
    vi.mocked(getLatestTafs).mockResolvedValue({ data: [] } as never);
    const result = await loadOverview("t", "org", NOW);
    expect(result.run).toBeNull();
    expect(result.guidanceNote).toMatch(NOT_LOADED);
    expect(result.tafs).toEqual([]);
    expect(reportError).toHaveBeenCalledWith(
      expect.any(TypeError),
      "gmsdash-overview-guidance"
    );
  });
});
