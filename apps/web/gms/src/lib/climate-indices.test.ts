// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchClimateIndices as read } from "@/lib/climate-indices";

const kept = vi.hoisted(
  () => new Map<number, { at: number; value: unknown }>()
);

vi.mock("@/lib/env", () => ({
  env: { AUTH_API_URL: "https://example.test", AUTH_API_V1_STR: "/api/v1" },
}));
// Like Next's cache: what the callback returns is kept, what it throws is not. An
// old entry is still returned, while a new read runs behind it.
vi.mock("next/cache", () => ({
  unstable_cache:
    (
      load: (year: number) => Promise<unknown>,
      _key: string[],
      { revalidate }: { revalidate: number }
    ) =>
    (year: number) => {
      const refresh = async () => {
        const value = await load(year);
        kept.set(year, { at: Date.now(), value });
        return value;
      };
      const entry = kept.get(year);
      if (!entry) return refresh();
      if (Date.now() - entry.at >= revalidate * 1000) {
        refresh().catch(() => undefined);
      }
      return Promise.resolve(entry.value);
    },
}));

const years = [{ year: 2010 }].map(({ year }) => ({
  year,
  annual: {
    period: String(year),
    tx_days: 365,
    tn_days: 365,
    rain_days_reported: 365,
    tmm_days: 365,
    expected_days: 365,
    incomplete: [],
  },
  provisional: false,
  to_date: false,
}));

/** Readings of a year that came in later, before the yearly series is ready. */
const climate = {
  station_id: "78958",
  year: 1950,
  annual: years[0]?.annual,
  months: [],
  provisional: false,
  to_date: false,
};

/** Answers in order; the last one repeats. Records the years asked for. */
function api(...answers: (object | number)[]): string[] {
  const asked: string[] = [];
  vi.stubGlobal("fetch", (url: URL) => {
    const answer = answers[Math.min(asked.length, answers.length - 1)];
    asked.push(url.searchParams.get("year") ?? "");
    return Promise.resolve(
      typeof answer === "number"
        ? new Response(null, { status: answer })
        : Response.json(answer)
    );
  });
  return asked;
}

let clock = Date.parse("2026-12-22T12:00:00Z");

beforeEach(() => {
  kept.clear();
  // A day later each time, so no short-lived answer of another test is left.
  clock += 86_400_000;
  vi.useFakeTimers({ now: clock, toFake: ["Date"] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("fetchClimateIndices", () => {
  it("keeps a complete answer, and one without the series for 15 seconds", async () => {
    const asked = api(
      { climate: null, years: null },
      { climate: null, years },
      { climate: null, years: null }
    );
    expect(await read(2026)).toEqual({ status: "no-data", years: null });
    vi.setSystemTime(clock + 14_999);
    expect(await read(2026)).toEqual({ status: "no-data", years: null });
    expect(asked).toEqual(["2026"]);
    vi.setSystemTime(clock + 15_000);
    expect(await read(2026)).toEqual({ status: "no-data", years });
    expect(await read(2026)).toEqual({ status: "no-data", years });
    expect(asked).toEqual(["2026", "2026"]);
  });

  it("does not keep a failed read", async () => {
    api(503, { climate: null, years });
    expect(await read(2026)).toEqual({ status: "unavailable" });
    expect(await read(2026)).toEqual({ status: "no-data", years });
  });

  it("asks once for a year before the known series, and for no other year", async () => {
    const asked = api({ climate: null, years });
    await read(2026);
    expect(await read(2009)).toEqual({ status: "no-data", years });
    await read(2009);
    expect(asked).toEqual(["2026", "2009"]);
  });
});

describe("a kept answer that the refreshes do not replace", () => {
  const HOUR = 3_600_000;

  it("shows new readings after an hour, also without the series", async () => {
    api({ climate: null, years }, { climate, years: null });
    expect(await read(1950)).toEqual({ status: "no-data", years });
    vi.setSystemTime(clock + HOUR + 1);
    expect(await read(1950)).toMatchObject({
      status: "ok",
      data: { year: 1950 },
      years: null,
    });
  });

  it("stays within the hour", async () => {
    api({ climate: null, years }, { climate, years: null });
    await read(1950);
    vi.setSystemTime(clock + HOUR);
    expect(await read(1950)).toEqual({ status: "no-data", years });
  });

  it("stays after an hour while the API is down", async () => {
    api({ climate: null, years }, 503);
    await read(1950);
    vi.setSystemTime(clock + HOUR + 1);
    expect(await read(1950)).toEqual({ status: "no-data", years });
  });

  it.each([
    ["answers without the series", { climate, years: null }],
    ["is down", 503],
  ])(
    "asks once for two views in 15 seconds when the API %s",
    async (_, late) => {
      const asked = api({ climate: null, years }, late);
      await read(1950);
      vi.setSystemTime(clock + HOUR + 1);
      const first = await read(1950);
      // The first read, the refresh behind the kept answer and the direct read.
      expect(asked).toHaveLength(3);
      vi.setSystemTime(clock + HOUR + 15_000);
      expect(await read(1950)).toEqual(first);
      expect(asked).toHaveLength(3);
    }
  );
});
