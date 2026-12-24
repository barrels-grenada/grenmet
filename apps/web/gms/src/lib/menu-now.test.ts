import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchPublicTides } from "@/lib/almanac";
import { readMenuNow } from "@/lib/menu-now";
import { fetchPublishedProducts } from "@/lib/products";
import { getWeatherSnapshot } from "@/lib/weather-snapshot";

vi.mock("@/lib/products", () => ({ fetchPublishedProducts: vi.fn() }));
vi.mock("@/lib/weather-snapshot", () => ({ getWeatherSnapshot: vi.fn() }));
vi.mock("@/lib/almanac", async (original) => ({
  ...(await original<typeof import("@/lib/almanac")>()),
  fetchPublicTides: vi.fn(),
}));

const now = new Date("2026-12-23T20:30:00Z");
const reading = (observedAt: string) =>
  ({
    current: { observedAt, temperature: 31, weather: "Mostly clear" },
  }) as never;

describe("readMenuNow", () => {
  beforeEach(() => {
    vi.mocked(fetchPublicTides).mockResolvedValue({
      status: "unavailable",
    } as never);
    vi.mocked(fetchPublishedProducts).mockResolvedValue({
      products: [],
      status: "ok",
    });
  });

  it("says the temperature and sky of a fresh reading", async () => {
    vi.mocked(getWeatherSnapshot).mockResolvedValue(
      reading("2026-12-23T20:00:00Z")
    );
    expect(await readMenuNow(now)).toEqual({
      sea: null,
      weather: { sky: "Mostly clear", temperature: 31 },
    });
  });

  it("never passes an old reading off as now", async () => {
    vi.mocked(getWeatherSnapshot).mockResolvedValue(
      reading("2026-12-23T12:00:00Z")
    );
    expect((await readMenuNow(now)).weather).toBeNull();
  });
});
