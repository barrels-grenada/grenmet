// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchClimateIndices as read } from "@/lib/climate-indices";

const kept = vi.hoisted(() => new Map<number, unknown>());

vi.mock("@/lib/env", () => ({
  env: { AUTH_API_URL: "https://example.test", AUTH_API_V1_STR: "/api/v1" },
}));
// Like Next's cache: what the callback returns is kept, what it throws is not.
vi.mock("next/cache", () => ({
  unstable_cache:
    (load: (year: number) => Promise<unknown>) => async (year: number) => {
      if (!kept.has(year)) kept.set(year, await load(year));
      return kept.get(year);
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
  // An hour later each time, so no short-lived answer of another test is left.
  clock += 3_600_000;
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
