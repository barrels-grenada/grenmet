import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  client: vi.fn(),
  cookie: vi.fn(),
  exchange: vi.fn(),
  list: vi.fn(),
  report: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@barrelsgd/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@barrelsgd/api-client")>()),
  createClient: mocks.client,
  eregisterListRegisterObservations: mocks.list,
}));
vi.mock("@/lib/server-session", () => ({
  exchangeSessionForAccessToken: mocks.exchange,
  isAuthApiError: (error: unknown) =>
    error instanceof Error && "status" in error,
  readSessionCookie: mocks.cookie,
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

import { clientForAccount, loadLatestMetar } from "./home-loaders";

const BEN = { email: "ben@example.test", full_name: "Ben", id: "account-ben" };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.cookie.mockResolvedValue("opaque-session");
  mocks.exchange.mockResolvedValue({ access_token: "ben-token", user: BEN });
  mocks.client.mockImplementation(({ headers }) => ({
    headers,
    interceptors: { request: { use: vi.fn() } },
  }));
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

describe("clientForAccount", () => {
  it("gives the client of the session that it checked", async () => {
    expect(await clientForAccount("account-ben")).toMatchObject({
      client: { headers: { Authorization: "Bearer ben-token" } },
    });
    expect(mocks.exchange).toHaveBeenCalledTimes(1);
  });

  it("refuses a page of another account and says who is signed in", async () => {
    expect(await clientForAccount("account-ann")).toEqual({
      error: expect.stringContaining("Ben is signed in now"),
      signedIn: { email: "ben@example.test", name: "Ben" },
    });
    expect(mocks.client).not.toHaveBeenCalled();
  });

  it("refuses a call that names no account", async () => {
    expect(await clientForAccount("")).toEqual({
      error: expect.stringContaining("out of date"),
    });
  });

  it.each([
    ["nobody is signed in", () => mocks.cookie.mockResolvedValue(null), 0],
    [
      "the session has ended",
      () =>
        mocks.exchange.mockRejectedValue(
          Object.assign(new Error("ended"), { status: 401 })
        ),
      0,
    ],
    [
      "the check fails",
      () => mocks.exchange.mockRejectedValue(new Error("network")),
      1,
    ],
  ])("says that nothing was sent when %s", async (_, given, reports) => {
    given();
    expect(await clientForAccount("account-ben")).toEqual({
      error: expect.stringContaining("Nothing was sent"),
    });
    expect(mocks.report).toHaveBeenCalledTimes(reports);
  });
});
