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
    appName: "gaa-admin",
    sessionCookieName: "session",
    authAppUrl: "https://auth.barrels.test",
    authApiBaseUrl: "https://api.barrels.test",
    authApiPrefix: "/api/v1",
  }),
  getSignedOutUrl: () => "https://auth.barrels.test/signed-out?app=gaa-admin",
}));
const releaseSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/server-session", () => ({
  readSessionCookie: async () => "session-token",
  releaseSession,
  clearSessionCookieOnResponse: vi.fn(),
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

function post(accept: string, query = "") {
  return POST(
    new Request(`http://web-admin:3001/auth/logout${query}`, {
      method: "POST",
      headers: {
        accept,
        host: "admin.barrels.test",
        origin: "https://admin.barrels.test",
      },
    })
  );
}

describe("logout", () => {
  it("warns the person when the browser sign-out was not confirmed", async () => {
    const error = new Error("offline");
    vi.mocked(fetch).mockRejectedValue(error);
    const response = await post("text/html");
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      "https://auth.barrels.test/signed-out?app=gaa-admin&done=not-ended"
    );
    expect(response.headers.get("set-cookie")).toContain("session=;");
    expect(reportError).toHaveBeenCalledWith(error, "gaa-admin-logout");
  });

  it("does not tell a fetch caller that an unconfirmed sign-out worked", async () => {
    vi.mocked(fetch).mockRejectedValue(new Error("offline"));
    const response = await post("*/*");
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ ok: false });
    expect(response.headers.get("set-cookie")).toContain("session=;");
  });
  it("lands browser form posts on the auth signed-out page, not back on sign-in", async () => {
    const response = await post("text/html");
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      "https://auth.barrels.test/signed-out?app=gaa-admin"
    );
  });

  it("ends nothing for a page that was opened for another account", async () => {
    refuseSignOutOfOther.mockResolvedValueOnce(
      new Response("Nobody was signed out", { status: 409 })
    );
    const response = await post("text/html");
    expect(response.status).toBe(409);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("signs out of this device", async () => {
    await post("text/html");
    expect(vi.mocked(fetch).mock.calls[0]?.[1]?.body).toContain(
      '"this_device":true'
    );
    expect(releaseSession).not.toHaveBeenCalled();
  });

  it("lets only its own sign-in go when the page found its session ended", async () => {
    releaseSession.mockRejectedValueOnce(new Error("expired"));
    const response = await post("text/html", "?session=ended");
    expect(response.headers.get("location")).toBeNull();
    expect(await response.json()).toEqual({ ok: true });
    expect(releaseSession).toHaveBeenCalledWith("session-token");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("still signs the browser out when the upstream session is already gone", async () => {
    vi.mocked(fetch).mockImplementation(
      async () => new Response(null, { status: 401 })
    );
    const response = await post("text/html");
    expect(response.status).toBe(303);
  });

  it("answers fetch callers with JSON", async () => {
    const response = await post("*/*");
    expect(await response.json()).toEqual({ ok: true });
  });

  it("refuses a cross-origin or origin-less POST and keeps the session", async () => {
    for (const origin of ["https://evil.barrels.test", null]) {
      const headers = new Headers({ host: "admin.barrels.test" });
      if (origin) headers.set("origin", origin);
      const response = await POST(
        new Request("http://web-admin:3001/auth/logout", {
          method: "POST",
          headers,
        })
      );
      expect(response.status).toBe(403);
    }
    expect(fetch).not.toHaveBeenCalled();
  });
});
