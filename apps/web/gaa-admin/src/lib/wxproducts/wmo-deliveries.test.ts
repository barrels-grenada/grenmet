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
import { loadWmoDeliveries } from "./wmo-deliveries";

const body = {
  days: [{ day: "2026-12-15", expected: 24, late: 1, missing: 2, on_time: 21 }],
  on_time_minutes: 30,
  source_note: "From the send log.",
  station_id: "78958",
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", mocks.fetch);
  mocks.cookie.mockResolvedValue("opaque-secret");
});
afterEach(() => vi.unstubAllGlobals());

it("asks for 30 days of 78958 with the session cookie only", async () => {
  mocks.fetch.mockResolvedValue(Response.json(body));
  const result = await loadWmoDeliveries();
  const [url, options] = nth(mocks.fetch.mock.calls);
  expect(url.pathname).toBe("/api/v1/eregister/wmo-deliveries");
  expect(url.searchParams.get("station_id")).toBe("78958");
  expect(url.searchParams.get("days")).toBe("30");
  expect(options).toMatchObject({
    headers: { Cookie: "session=opaque-secret" },
    cache: "no-store",
    redirect: "error",
  });
  expect(result?.days[0]?.expected).toBe(24);
});

it("gives one generic message for any 403, not a guess at the cause", async () => {
  mocks.fetch.mockResolvedValue(new Response("{}", { status: 403 }));
  await expect(loadWmoDeliveries()).rejects.toThrow(
    "Your account cannot view WMO deliveries."
  );
});

it("fails clearly when signed out, expired or the API is down", async () => {
  mocks.cookie.mockResolvedValue(null);
  await expect(loadWmoDeliveries()).rejects.toThrow("Sign in");
  mocks.cookie.mockResolvedValue("opaque-secret");
  mocks.fetch.mockResolvedValue(new Response("{}", { status: 401 }));
  await expect(loadWmoDeliveries()).rejects.toThrow("Sign in again");
  mocks.fetch.mockResolvedValue(new Response("{}", { status: 500 }));
  await expect(loadWmoDeliveries()).rejects.toThrow("unavailable");
});
