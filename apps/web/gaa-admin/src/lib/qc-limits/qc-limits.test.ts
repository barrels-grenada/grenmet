import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ cookie: vi.fn(), fetch: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/server-session", () => ({ readSessionCookie: mocks.cookie }));
vi.mock("@/lib/auth-config", () => ({
  getAuthApiBaseUrl: () => "http://api.test",
  getAuthApiPrefix: () => "/api/v1",
  getSessionCookieName: () => "session",
}));

import { loadQcLimits } from "./qc-limits";

const row = {
  element: "air_temperature",
  max_step: null,
  range_max: 45,
  range_min: -5,
  spike_sigma: null,
  spike_window: null,
  station_id: null,
  step_window_minutes: null,
  stuck_count: null,
  updated_at: "2026-12-16T10:00:00Z",
};

function reply(status: number, body: unknown = {}) {
  return new Response(JSON.stringify(body), { status });
}

beforeEach(() => {
  mocks.cookie.mockResolvedValue("secret");
  vi.stubGlobal("fetch", mocks.fetch);
});
afterEach(() => {
  vi.unstubAllGlobals();
  mocks.fetch.mockReset();
});

it("reads limits and flags with the session cookie", async () => {
  mocks.fetch.mockImplementation((url: URL) =>
    Promise.resolve(
      url.pathname.endsWith("qc-limits")
        ? reply(200, { limits: [row] })
        : reply(200, { observations: [] })
    )
  );
  const result = await loadQcLimits();
  expect(result.limits).toHaveLength(1);
  expect(result.flags).toEqual([]);
  const init = mocks.fetch.mock.calls[0]?.[1] as RequestInit;
  expect(init.headers).toEqual({ Cookie: "session=secret" });
  expect(init.cache).toBe("no-store");
  expect(init.redirect).toBe("manual");
});

it("needs a session", async () => {
  mocks.cookie.mockResolvedValue(null);
  await expect(loadQcLimits()).rejects.toThrow("Sign in");
  expect(mocks.fetch).not.toHaveBeenCalled();
});

it.each([
  [401, "Sign in again"],
  [403, "cannot view"],
  [307, "unavailable"],
  [500, "unavailable"],
])("turns a %s into a readable error", async (status, message) => {
  mocks.fetch.mockResolvedValue(reply(status));
  await expect(loadQcLimits()).rejects.toThrow(message);
});
