vi.mock("server-only", () => ({}));

import { beforeEach, describe, expect, it, vi } from "vitest";

const readSessionCookie = vi.hoisted(() => vi.fn());
const logoutAllSessions = vi.hoisted(() => vi.fn());
vi.mock("@/lib/server-session", () => ({
  readSessionCookie,
  logoutAllSessions,
  clearSessionCookieOnResponse: vi.fn(),
}));
vi.mock("@/lib/auth-config", () => ({
  getSignedOutUrl: ({ all }: { all?: boolean } = {}) =>
    `https://auth.barrels.test/signed-out?app=gaa-admin${all ? "&all=1" : ""}`,
}));

import { POST } from "./route";

function post(
  accept: string,
  origin: string | null = "https://app.barrels.test"
) {
  const headers = new Headers({ accept, host: "app.barrels.test" });
  if (origin) headers.set("origin", origin);
  return POST(
    new Request("http://web-admin:3001/auth/logout-all", {
      method: "POST",
      headers,
    })
  );
}

describe("logout-all", () => {
  beforeEach(() => {
    logoutAllSessions.mockReset();
  });

  it("ends every session and lands on the signed-out-everywhere page", async () => {
    readSessionCookie.mockResolvedValue("admin-session");
    const response = await post("text/html");
    expect(logoutAllSessions).toHaveBeenCalledWith("admin-session");
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      "https://auth.barrels.test/signed-out?app=gaa-admin&all=1"
    );
  });

  it("does not claim every session ended when the API call fails", async () => {
    readSessionCookie.mockResolvedValue("admin-session");
    logoutAllSessions.mockRejectedValue(new Error("down"));
    const response = await post("text/html");
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      "https://auth.barrels.test/signed-out?app=gaa-admin"
    );
  });

  it("does not claim every session ended when there is no session cookie", async () => {
    readSessionCookie.mockResolvedValue(null);
    const response = await post("text/html");
    expect(logoutAllSessions).not.toHaveBeenCalled();
    expect(response.headers.get("location")).toBe(
      "https://auth.barrels.test/signed-out?app=gaa-admin"
    );
  });

  it("answers fetch callers with JSON", async () => {
    readSessionCookie.mockResolvedValue(null);
    const response = await post("application/json");
    expect(await response.json()).toEqual({ ok: true });
  });

  it("refuses a POST from another barrels.gd host", async () => {
    readSessionCookie.mockResolvedValue("admin-session");
    logoutAllSessions.mockClear();
    const response = await post("text/html", "https://evil.barrels.test");
    expect(response.status).toBe(403);
    expect(logoutAllSessions).not.toHaveBeenCalled();
  });

  it("refuses a POST with no Origin", async () => {
    readSessionCookie.mockResolvedValue("admin-session");
    logoutAllSessions.mockClear();
    const response = await post("text/html", null);
    expect(response.status).toBe(403);
    expect(logoutAllSessions).not.toHaveBeenCalled();
  });
});
