vi.mock("server-only", () => ({}));

import { describe, expect, it, vi } from "vitest";

const readSessionCookie = vi.hoisted(() => vi.fn());
const logoutSession = vi.hoisted(() => vi.fn());
const releaseSession = vi.hoisted(() => vi.fn());
const refuseSignOutOfOther = vi.hoisted(() => vi.fn());
vi.mock("@barrelsgd/auth/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@barrelsgd/auth/server")>()),
  refuseSignOutOfOther,
}));
vi.mock("@/lib/server-session", () => ({
  readSessionCookie,
  logoutSession,
  releaseSession,
  clearSessionCookieOnResponse: vi.fn(),
}));
vi.mock("@/lib/auth-config", () => ({
  getAuthConfig: () => ({}),
  getSignedOutUrl: () => "https://auth.barrels.test/signed-out?app=gaa-admin",
}));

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
  it("lands browser form posts on the auth signed-out page, not back on sign-in", async () => {
    readSessionCookie.mockResolvedValue(null);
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
    expect(logoutSession).not.toHaveBeenCalled();
  });

  it("signs out of this device", async () => {
    readSessionCookie.mockResolvedValue("admin-session");
    await post("text/html");
    expect(logoutSession).toHaveBeenCalledWith("admin-session");
    expect(releaseSession).not.toHaveBeenCalled();
  });

  it("lets only its own sign-in go when the page found its session ended", async () => {
    readSessionCookie.mockResolvedValue("admin-session");
    logoutSession.mockClear();
    await post("*/*", "?session=ended");
    expect(releaseSession).toHaveBeenCalledWith("admin-session");
    expect(logoutSession).not.toHaveBeenCalled();
  });

  it("still signs the browser out when the upstream session is already gone", async () => {
    readSessionCookie.mockResolvedValue("admin-session");
    logoutSession.mockRejectedValueOnce(new Error("revoked"));
    const response = await post("text/html");
    expect(response.status).toBe(303);
  });

  it("answers fetch callers with JSON", async () => {
    readSessionCookie.mockResolvedValue(null);
    const response = await post("*/*");
    expect(await response.json()).toEqual({ ok: true });
  });

  it("refuses a cross-origin or origin-less POST and keeps the session", async () => {
    readSessionCookie.mockResolvedValue("admin-session");
    logoutSession.mockClear();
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
    expect(logoutSession).not.toHaveBeenCalled();
  });
});
