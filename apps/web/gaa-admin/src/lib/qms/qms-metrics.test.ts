import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ cookie: vi.fn(), fetch: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/server-session", () => ({ readSessionCookie: mocks.cookie }));
vi.mock("@/lib/auth-config", () => ({
  getAuthApiBaseUrl: () => "http://api.test",
  getAuthApiPrefix: () => "/api/v1",
  getSessionCookieName: () => "session",
}));

import { nth } from "@/test/nth";
import { cleanRange, loadQmsMetrics } from "./qms-metrics";

const body = {
  end: "2026-12-15",
  generated_at: "2026-12-16T10:00:00Z",
  metrics: [
    {
      denominator: 24,
      key: "products_on_time",
      label: "Products issued on time",
      numerator: 24,
      scope: "Hourly SYNOP.",
      status: "met",
      target_percent: 95,
      unit: "hours",
      unmeasured_reason: null,
      value_percent: 100,
    },
  ],
  start: "2026-12-15",
  station_id: "78958",
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", mocks.fetch);
  mocks.cookie.mockResolvedValue("opaque-secret");
});
afterEach(() => vi.unstubAllGlobals());

it("asks the org route with the session cookie and the chosen range", async () => {
  mocks.fetch.mockResolvedValue(Response.json(body));
  const result = await loadQmsMetrics({
    end: "2026-12-15",
    start: "2026-12-01",
  });
  const [url, options] = nth(mocks.fetch.mock.calls);
  expect(url.pathname).toBe("/api/v1/eregister/org/qms-metrics");
  expect(url.searchParams.get("start")).toBe("2026-12-01");
  expect(url.searchParams.get("end")).toBe("2026-12-15");
  expect(options).toMatchObject({
    headers: { Cookie: "session=opaque-secret" },
    cache: "no-store",
    redirect: "manual",
  });
  expect(result.metrics[0]?.status).toBe("met");
});

it("sends no range when none is given", async () => {
  mocks.fetch.mockResolvedValue(Response.json(body));
  await loadQmsMetrics();
  expect(nth(mocks.fetch.mock.calls)[0].search).toBe("");
});

it.each([
  [401, "Sign in again to view quality metrics."],
  [403, "Your account cannot view quality metrics."],
  [422, "Choose a valid range: up to 366 days, start before end."],
  [307, "Quality metrics are unavailable. Try again later."],
  [503, "Quality metrics are unavailable. Try again later."],
])("turns a %i into a plain message", async (status, message) => {
  mocks.fetch.mockResolvedValue(new Response("{}", { status }));
  await expect(loadQmsMetrics()).rejects.toThrow(message);
});

it("refuses without a session before any request", async () => {
  mocks.cookie.mockResolvedValue(null);
  await expect(loadQmsMetrics()).rejects.toThrow(
    "Sign in to view quality metrics."
  );
  expect(mocks.fetch).not.toHaveBeenCalled();
});

it("drops anything that is not a plain date from the query", () => {
  expect(
    cleanRange({ end: ["2026-12-01", "x"], start: "2026-12-01&days=9" })
  ).toEqual({ end: undefined, start: undefined });
  expect(cleanRange({ end: "2026-12-02", start: "2026-12-01" })).toEqual({
    end: "2026-12-02",
    start: "2026-12-01",
  });
});
