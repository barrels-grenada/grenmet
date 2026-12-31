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

import { nth } from "@/test/nth";
import { cleanDay, loadMissingHours } from "./missing-hours";

const body = {
  counts: { late: 0, missing: 0, pending: 0, recorded: 0, sent: 1 },
  end: "2026-12-10",
  expected_hours_utc: [0],
  generated_at: "2026-12-10T12:10:00Z",
  hours: [
    {
      hour: "2026-12-10T00:00:00Z",
      sent_at: "2026-12-10T00:05:00Z",
      status: "sent",
    },
  ],
  start: "2026-12-10",
  station_id: "78958",
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", mocks.fetch);
  mocks.cookie.mockResolvedValue("opaque-secret");
});
afterEach(() => vi.unstubAllGlobals());

it("asks for one day of 78958 with the session cookie", async () => {
  mocks.fetch.mockResolvedValue(Response.json(body));
  const result = await loadMissingHours("2026-12-10");
  const [url, options] = nth(mocks.fetch.mock.calls);
  expect(url.pathname).toBe("/api/v1/eregister/org/missing-hours");
  expect(url.searchParams.get("start")).toBe("2026-12-10");
  expect(url.searchParams.get("end")).toBe("2026-12-10");
  expect(url.searchParams.get("station_id")).toBe("78958");
  expect(options.headers.Cookie).toBe("session=opaque-secret");
  expect(options.redirect).toBe("manual");
  expect(result.ok && result.data.counts.sent).toBe(1);
});

it.each([
  [401, "Sign in again"],
  [403, "cannot view"],
  [422, "no observer hours"],
  [307, "unavailable"],
  [500, "unavailable"],
])("turns a %i into a readable message", async (status, message) => {
  mocks.fetch.mockResolvedValue(new Response("{}", { status }));
  expect(await loadMissingHours("2026-12-10")).toEqual({
    message: expect.stringContaining(message),
    ok: false,
  });
});

it("needs a session", async () => {
  mocks.cookie.mockResolvedValue(null);
  expect(await loadMissingHours("2026-12-10")).toEqual({
    message: "Sign in to view the missing hours.",
    ok: false,
  });
  expect(mocks.fetch).not.toHaveBeenCalled();
});

it("keeps only a real calendar day, else today", () => {
  const now = new Date("2026-12-17T09:00:00Z");
  expect(cleanDay("2026-12-10", now)).toBe("2026-12-10");
  expect(cleanDay("2026-02-31", now)).toBe("2026-12-17");
  expect(cleanDay("nope", now)).toBe("2026-12-17");
  expect(cleanDay(["2026-12-10"], now)).toBe("2026-12-17");
  expect(cleanDay(undefined, now)).toBe("2026-12-17");
  expect(cleanDay("1999-12-31", now)).toBe("2026-12-17");
  expect(cleanDay("2000-01-01", now)).toBe("2000-01-01");
});
