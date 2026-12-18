vi.mock("server-only", () => ({}));

import { beforeEach, describe, expect, it, vi } from "vitest";

const readSessionCookie = vi.hoisted(() => vi.fn());
const logoutAllSessions = vi.hoisted(() => vi.fn());
vi.mock("@barrelsgd/auth/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@barrelsgd/auth/server")>()),
  readSessionCookie,
  logoutAllSessions,
  clearSessionCookieOnResponse: vi.fn(),
}));
vi.mock("@/lib/auth-config", () => ({
  getAuthConfig: () => ({}),
  getSignedOutUrl: ({ all }: { all?: boolean } = {}) =>
    `https://auth.barrels.test/signed-out${all ? "?all=1" : ""}`,
}));

import { POST } from "./route";

function post(origin: string | null) {
  const headers = new Headers({ host: "app.barrels.test" });
  if (origin) headers.set("origin", origin);
  return POST(
    new Request("http://app:3000/auth/logout-all", { method: "POST", headers })
  );
}

describe("logout-all", () => {
  beforeEach(() => {
    readSessionCookie.mockReset().mockResolvedValue("session-token");
    logoutAllSessions.mockReset();
  });

  it("signs out a same-origin POST", async () => {
    const response = await post("https://app.barrels.test");
    expect(response.status).toBe(303);
    expect(logoutAllSessions).toHaveBeenCalledOnce();
    expect(response.headers.get("location")).toBe(
      "https://auth.barrels.test/signed-out?all=1"
    );
  });

  it("does not claim every session ended when the API call fails", async () => {
    logoutAllSessions.mockRejectedValue(new Error("down"));
    const response = await post("https://app.barrels.test");
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      "https://auth.barrels.test/signed-out"
    );
  });

  it("does not claim every session ended when there is no session cookie", async () => {
    readSessionCookie.mockResolvedValue(null);
    const response = await post("https://app.barrels.test");
    expect(logoutAllSessions).not.toHaveBeenCalled();
    expect(response.headers.get("location")).toBe(
      "https://auth.barrels.test/signed-out"
    );
  });

  it("refuses a POST from another barrels.gd host", async () => {
    const response = await post("https://evil.barrels.test");
    expect(response.status).toBe(403);
    expect(logoutAllSessions).not.toHaveBeenCalled();
  });

  it("refuses a POST with no Origin", async () => {
    const response = await post(null);
    expect(response.status).toBe(403);
    expect(logoutAllSessions).not.toHaveBeenCalled();
  });
});
