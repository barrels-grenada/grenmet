import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({
  env: { AUTH_API_URL: "http://api.example.test", AUTH_API_V1_STR: "/api/v1" },
}));

import { fetchClimateDaily } from "@/lib/climate-daily";

const body = (over: Record<string, unknown> = {}) => ({
  available: true,
  point: "st-georges",
  point_name: "St George's",
  lat: 12.05,
  lon: -61.75,
  provenance: {
    source: "NASA POWER",
    fetched_at: "2026-12-17T06:15:00Z",
    status: "external",
  },
  attribution: "NASA LaRC POWER Project",
  is_gms_product: false,
  stale: false,
  series: [{ date: "2026-12-16", precipitation_mm: 2.4, solar_kwh_m2: 5.1 }],
  ...over,
});

afterEach(() => vi.unstubAllGlobals());

describe("fetchClimateDaily", () => {
  it("asks for the point and days without cookies", async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json(body()));
    vi.stubGlobal("fetch", fetcher);
    const result = await fetchClimateDaily("st-georges", 7);
    expect(result.status).toBe("ok");
    const [url, init] = fetcher.mock.calls[0] ?? [];
    expect(String(url)).toBe(
      "http://api.example.test/api/v1/environment/public/climate-daily?point=st-georges&days=7"
    );
    expect(init).toMatchObject({
      credentials: "omit",
      next: { revalidate: 3600 },
    });
    expect(init).not.toHaveProperty("cache");
  });

  it("is unavailable when the API says available:false", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          Response.json(body({ available: false, series: [] }))
        )
    );
    expect((await fetchClimateDaily("carriacou", 3)).status).toBe(
      "unavailable"
    );
  });

  it("is unavailable on an error status, a bad body or a network failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("", { status: 503 }))
    );
    expect((await fetchClimateDaily("grenada-east", 2)).status).toBe(
      "unavailable"
    );
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(Response.json({ nope: 1 }))
    );
    expect((await fetchClimateDaily("grenada-east", 4)).status).toBe(
      "unavailable"
    );
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("down")));
    expect((await fetchClimateDaily("grenada-east", 5)).status).toBe(
      "unavailable"
    );
  });
});
