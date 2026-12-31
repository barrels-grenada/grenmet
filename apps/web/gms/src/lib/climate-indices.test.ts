// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { fetchClimateIndices } from "@/lib/climate-indices";

vi.mock("@/lib/env", () => ({
  env: { AUTH_API_URL: "https://example.test", AUTH_API_V1_STR: "/api/v1" },
}));

const MINUTE = 60_000;
const START = Date.parse("2026-12-22T12:00:00Z");

const annual = {
  period: "2010",
  tx_days: 365,
  tn_days: 365,
  rain_days_reported: 365,
  tmm_days: 365,
  expected_days: 365,
  incomplete: [],
};
const years = [{ year: 2010, annual, provisional: false, to_date: false }];

const readings = (year: number) => ({
  station_id: "78958",
  year,
  annual,
  months: [],
  provisional: false,
  to_date: false,
});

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

const after = (ms: number) => vi.setSystemTime(START + ms);

let read: typeof fetchClimateIndices;

beforeEach(async () => {
  vi.useFakeTimers({ now: START, toFake: ["Date"] });
  // A new server process: nothing is remembered from the test before.
  vi.resetModules();
  read = (await import("@/lib/climate-indices")).fetchClimateIndices;
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("holds a complete answer for 15 minutes", async () => {
  const asked = api(
    { climate: null, years },
    { climate: readings(2026), years }
  );
  expect(await read(2026)).toEqual({ status: "no-data", years });
  after(15 * MINUTE - 1);
  expect(await read(2026)).toEqual({ status: "no-data", years });
  expect(asked).toHaveLength(1);
  after(15 * MINUTE);
  expect(await read(2026)).toMatchObject({ status: "ok", years });
  expect(asked).toHaveLength(2);
});

it("keeps new readings beside the earlier series, also after a failed read", async () => {
  api({ climate: null, years }, { climate: readings(1950), years: null }, 503);
  await read(1950);
  const shown = { status: "ok", data: { year: 1950 }, years };
  after(15 * MINUTE);
  expect(await read(1950)).toMatchObject(shown);
  after(16 * MINUTE);
  expect(await read(1950)).toMatchObject(shown);
});

it("asks once in 15 seconds for twenty views while the series is missing", async () => {
  const asked = api({ climate: readings(2026), years: null });
  const first = await read(2026);
  expect(first).toMatchObject({ status: "ok", years: null });
  const later = Array.from({ length: 19 }, (_, view) => {
    after((view + 1) * 700);
    return read(2026);
  });
  expect(await Promise.all(later)).toEqual(later.map(() => first));
  expect(asked).toHaveLength(1);
  after(15_000);
  await read(2026);
  expect(asked).toHaveLength(2);
});

it("makes one request for ten views at once", async () => {
  const asked = api({ climate: null, years });
  const views = await Promise.all(Array.from({ length: 10 }, () => read(2026)));
  expect(views).toEqual(views.map(() => ({ status: "no-data", years })));
  expect(asked).toHaveLength(1);
});

it("does not mix two years", async () => {
  const asked = api(
    { climate: readings(2025), years },
    { climate: readings(1950), years }
  );
  await read(2025);
  await read(1950);
  expect(await read(2025)).toMatchObject({ data: { year: 2025 } });
  expect(await read(1950)).toMatchObject({ data: { year: 1950 } });
  expect(asked).toEqual(["2025", "1950"]);
});

it("reads again 15 seconds after a failed first read", async () => {
  const asked = api(503, { climate: null, years });
  expect(await read(2026)).toEqual({ status: "unavailable" });
  after(14_999);
  expect(await read(2026)).toEqual({ status: "unavailable" });
  expect(asked).toHaveLength(1);
  after(15_000);
  expect(await read(2026)).toEqual({ status: "no-data", years });
});
