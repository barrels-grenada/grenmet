import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ cookie: vi.fn(), fetch: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/server-session", () => ({ readSessionCookie: mocks.cookie }));
vi.mock("@/lib/auth-config", () => ({
  getAuthApiBaseUrl: () => "http://api.test",
  getAuthApiPrefix: () => "/api/v1",
  getSessionCookieName: () => "session",
}));

vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

import { reportError } from "@/lib/report-error";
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
    redirect: "manual",
  });
  expect(result.ok && result.data.days[0]?.expected).toBe(24);
});

it("reports unavailable when the deliveries API redirects with a usable body", async () => {
  mocks.fetch.mockResolvedValue(Response.json(body, { status: 307 }));
  expect(await loadWmoDeliveries()).toEqual({
    message: expect.stringContaining("unavailable"),
    ok: false,
  });
});

it("gives one generic message for any 403, not a guess at the cause", async () => {
  mocks.fetch.mockResolvedValue(new Response("{}", { status: 403 }));
  expect(await loadWmoDeliveries()).toEqual({
    message: "Your account cannot view WMO deliveries.",
    ok: false,
  });
  expect(reportError).not.toHaveBeenCalled();
});

it("fails clearly when signed out, expired or the API is down", async () => {
  const said = async () => {
    const read = await loadWmoDeliveries();
    return read.ok ? null : read.message;
  };
  mocks.cookie.mockResolvedValue(null);
  expect(await said()).toBe("Sign in to view WMO deliveries.");
  mocks.cookie.mockResolvedValue("opaque-secret");
  mocks.fetch.mockResolvedValue(new Response("{}", { status: 401 }));
  expect(await said()).toBe("Sign in again to view WMO deliveries.");
  expect(reportError).not.toHaveBeenCalled();
  mocks.fetch.mockResolvedValue(new Response("{}", { status: 500 }));
  expect(await said()).toContain("unavailable");
  mocks.fetch.mockRejectedValue(new Error("timed out"));
  expect(await said()).toContain("unavailable");
  mocks.fetch.mockResolvedValue(Response.json({ days: "none" }));
  expect(await said()).toContain("unavailable");
  expect(reportError).toHaveBeenCalledTimes(3);
});
