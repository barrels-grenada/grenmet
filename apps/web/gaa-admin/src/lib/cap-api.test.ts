import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { reportError } from "@/lib/report-error";
import { getLatestActiveAlerts } from "./cap-api";

vi.mock("@/lib/auth-config", () => ({
  getCapApiBaseUrl: () => "http://localhost:8000",
}));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const LATEST_URL = "http://localhost:8000/api/cap/latest-active";
const EMPTY_LIST = { count: 0, data: [] };

const server = setupServer();

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  server.resetHandlers();
});
afterAll(() => server.close());

describe("public CAP feeds", () => {
  it("returns the alerts when the feed answers", async () => {
    server.use(http.get(LATEST_URL, () => HttpResponse.json(EMPTY_LIST)));
    const feed = await getLatestActiveAlerts();
    expect(feed).toMatchObject({
      status: "ok",
      value: { count: EMPTY_LIST.count, data: EMPTY_LIST.data },
    });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("is unavailable, never an empty list, when the feed answers with an error", async () => {
    server.use(
      http.get(LATEST_URL, () =>
        HttpResponse.json({ detail: "down" }, { status: 503 })
      )
    );
    expect(await getLatestActiveAlerts()).toEqual({ status: "unavailable" });
    expect(reportError).toHaveBeenCalledWith(expect.any(Error), "cap-feed");
  });

  it("is unavailable, and reported, when the feed cannot be reached", async () => {
    server.use(http.get(LATEST_URL, () => HttpResponse.error()));
    expect(await getLatestActiveAlerts()).toEqual({ status: "unavailable" });
    expect(reportError).toHaveBeenCalledWith(expect.anything(), "cap-feed");
  });

  it("is unavailable when the feed answers with the wrong shape", async () => {
    server.use(
      http.get(LATEST_URL, () => HttpResponse.json({ unexpected: true }))
    );
    expect((await getLatestActiveAlerts()).status).toBe("unavailable");
  });
});
