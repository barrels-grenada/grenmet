import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  report: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@barrelsgd/api-client", () => ({
  createClient: () => ({ interceptors: { request: { use: vi.fn() } } }),
  eregisterListRegisterObservations: mocks.list,
}));
vi.mock("@/lib/server-session", () => ({
  exchangeSessionForAccessToken: async () => ({ access_token: "test-token" }),
  readSessionCookie: async () => "opaque-session",
}));
vi.mock("@/lib/auth-config", () => ({
  getAuthApiBaseUrl: () => "http://api.test",
  getAuthApiPrefix: () => "/api/v1",
}));
vi.mock("@/lib/report-error", () => ({ reportError: mocks.report }));
vi.mock("@/components/hr/dashboard/load-dashboard", () => ({
  loadDashboard: vi.fn(),
}));
vi.mock("@/db/wxwatch/queries", () => ({
  getImagesByDateAndSynoptic: vi.fn(),
}));
vi.mock("@/lib/cap-api", () => ({ getLatestActiveAlerts: vi.fn() }));
vi.mock("@/lib/wxwatch/utils", () => ({ getTodayUTC: () => new Date() }));
// `cache` would share one result across tests; run each call fresh.
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  cache: <T>(fn: T) => fn,
}));

import { loadLatestMetar } from "./home-loaders";

beforeEach(() => {
  vi.resetAllMocks();
});

describe("loadLatestMetar", () => {
  it("asks for TGPY's station only", async () => {
    mocks.list.mockResolvedValue({
      data: { observations: [] },
      response: { status: 200 },
    });
    expect(await loadLatestMetar()).toEqual({ data: [], ok: true });
    const query = mocks.list.mock.calls[0]?.[0].query;
    expect(query).toMatchObject({ limit: 100, station_id: "78958" });
    // A METAR may be typed in a SYNOP row, and a correction of any state hides
    // its original, so neither the kind nor the state is filtered here.
    expect(query).not.toHaveProperty("kind");
    expect(query).not.toHaveProperty("state");
  });

  it.each([401, 403])(
    "shows a permission notice and does not report a %i",
    async (status) => {
      mocks.list.mockResolvedValue({ error: {}, response: { status } });
      expect(await loadLatestMetar()).toEqual({
        message: "Your account cannot read the observation register",
        ok: false,
      });
      expect(mocks.report).not.toHaveBeenCalled();
    }
  );

  it("still reports a server error", async () => {
    mocks.list.mockResolvedValue({ error: {}, response: { status: 500 } });
    expect(await loadLatestMetar()).toEqual({
      message: "METAR register unavailable",
      ok: false,
    });
    expect(mocks.report).toHaveBeenCalledTimes(1);
  });

  it("reports a network failure", async () => {
    mocks.list.mockRejectedValue(new Error("offline"));
    expect(await loadLatestMetar()).toMatchObject({ ok: false });
    expect(mocks.report).toHaveBeenCalledTimes(1);
  });
});
