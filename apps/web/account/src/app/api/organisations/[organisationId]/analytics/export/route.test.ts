import { beforeEach, describe, expect, it, vi } from "vitest";

const getSession = vi.hoisted(() => vi.fn());
const reportError = vi.hoisted(() => vi.fn());
const fetchMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/session", () => ({ getSession }));
vi.mock("@/lib/report-error", () => ({ reportError }));
vi.mock("@/lib/auth-config", () => ({
  getAuthConfig: () => ({
    authApiBaseUrl: "http://api.test",
    authApiPrefix: "/api/v1",
  }),
}));

import { GET } from "./route";

function call(organisationId = "org_1", query = "?days=7") {
  return GET(new Request(`http://localhost/x${query}`), {
    params: Promise.resolve({ organisationId }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  getSession.mockResolvedValue({ accessToken: "access" });
});

describe("GET analytics CSV export", () => {
  it("relays the API's CSV with the caller's token and the organisation header", async () => {
    fetchMock.mockResolvedValue(new Response("day,app\n", { status: 200 }));
    const response = await call();
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toContain("text/csv");
    expect(response.headers.get("Content-Disposition")).toContain("attachment");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.text()).toBe("day,app\n");
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toContain("/api/v1/analytics/org/export?start=");
    expect(init?.headers.Authorization).toBe("Bearer access");
    expect(init?.headers["X-Barrels-Organisation"]).toBe("org_1");
  });

  it("refuses a malformed organisation without calling the API", async () => {
    const response = await call("../etc");
    expect(response.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("asks for a sign-in without a session", async () => {
    getSession.mockResolvedValue(null);
    expect((await call()).status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("passes a refusal through, and reports an outage as 502", async () => {
    fetchMock.mockResolvedValue(new Response("no", { status: 403 }));
    expect((await call()).status).toBe(403);
    fetchMock.mockRejectedValue(new Error("down"));
    expect((await call()).status).toBe(502);
    expect(reportError).toHaveBeenCalled();
  });
});
