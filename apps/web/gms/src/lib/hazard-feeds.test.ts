import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({
  env: { AUTH_API_URL: "http://api.example.test", AUTH_API_V1_STR: "/api/v1" },
}));

import {
  fetchEarthquakes,
  fetchNaturalEvents,
  fetchSpaceWeather,
} from "@/lib/hazard-feeds";

const quakes = (over: Record<string, unknown> = {}) => ({
  available: true,
  radius_km: 500,
  min_magnitude: 4,
  attribution: "USGS",
  is_gms_product: false,
  stale: false,
  events: [],
  ...over,
});

afterEach(() => vi.unstubAllGlobals());

describe("hazard feeds", () => {
  it("asks the public environment route without cookies and keeps an empty list", async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json(quakes()));
    vi.stubGlobal("fetch", fetcher);
    const result = await fetchEarthquakes();
    expect(result.status).toBe("ok");
    const [url, init] = fetcher.mock.calls[0] ?? [];
    expect(String(url)).toBe(
      "http://api.example.test/api/v1/environment/public/earthquakes?days=30&limit=25"
    );
    expect(init).toMatchObject({ credentials: "omit", redirect: "manual" });
  });

  it("is unavailable when the feed is off (available:false)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(Response.json(quakes({ available: false })))
    );
    expect((await fetchEarthquakes()).status).toBe("unavailable");
  });

  it("is unavailable on an error status, a broken body or a network failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("", { status: 503 }))
    );
    expect((await fetchNaturalEvents()).status).toBe("unavailable");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(Response.json({ nope: 1 }))
    );
    expect((await fetchSpaceWeather()).status).toBe("unavailable");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("down")));
    expect((await fetchSpaceWeather()).status).toBe("unavailable");
  });
});
