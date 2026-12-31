import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const refuseSignOutOfOther = vi.hoisted(() => vi.fn());
vi.mock("@barrelsgd/auth/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@barrelsgd/auth/server")>()),
  refuseSignOutOfOther,
}));
vi.mock("next/headers", () => ({
  cookies: () => ({ get: () => ({ value: "session-token" }) }),
  headers: () => new Headers(),
}));
const reportError = vi.hoisted(() => vi.fn());
vi.mock("@/lib/report-error", () => ({ reportError }));
vi.mock("@/lib/auth-config", () => ({
  getAuthConfig: () => ({
    appName: "hr",
    sessionCookieName: "session",
    authAppUrl: "https://auth.barrels.test",
    authApiBaseUrl: "https://api.barrels.test",
    authApiPrefix: "/api/v1",
  }),
  getSignedOutUrl: () => "https://auth.barrels.test/signed-out?app=hr",
}));
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ message: "Signed out" }))
  );
});
afterEach(() => vi.unstubAllGlobals());

import { POST } from "./route";

function post(origin: string | null) {
  const headers = new Headers({ host: "app.barrels.test" });
  if (origin) headers.set("origin", origin);
  return POST(
    new Request("http://app:3000/auth/logout", { method: "POST", headers })
  );
}

describe("logout", () => {
  it("warns the person when the browser sign-out was not confirmed", async () => {
    const error = new Error("offline");
    vi.mocked(fetch).mockRejectedValue(error);
    const response = await post("https://app.barrels.test");
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      "https://auth.barrels.test/signed-out?app=hr&done=not-ended"
    );
    expect(response.headers.get("set-cookie")).toContain("session=;");
    expect(reportError).toHaveBeenCalledWith(error, "hr-logout");
  });
  it("signs out a same-origin POST", async () => {
    const response = await post("https://app.barrels.test");
    expect(response.status).toBe(303);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("ends nothing for a page that was opened for another account", async () => {
    refuseSignOutOfOther.mockResolvedValueOnce(
      new Response("Nobody was signed out", { status: 409 })
    );
    const response = await post("https://app.barrels.test");
    expect(response.status).toBe(409);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("refuses a POST from another barrels.gd host", async () => {
    const response = await post("https://evil.barrels.test");
    expect(response.status).toBe(403);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("refuses a POST with no Origin", async () => {
    const response = await post(null);
    expect(response.status).toBe(403);
    expect(fetch).not.toHaveBeenCalled();
  });
});
