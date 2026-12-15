import { beforeEach, describe, expect, it, vi } from "vitest";

const readSessionCookie = vi.hoisted(() => vi.fn());
const logoutAllSessions = vi.hoisted(() => vi.fn());
const clearSessionCookieOnResponse = vi.hoisted(() => vi.fn());
vi.mock("@barrelsgd/auth/server", () => ({
  readSessionCookie,
  logoutAllSessions,
  clearSessionCookieOnResponse,
}));
vi.mock("@/lib/auth-config", () => ({
  getAuthConfig: () => ({}),
  getSignedOutUrl: ({ all }: { all?: boolean } = {}) =>
    `https://auth.barrels.test/signed-out?app=account${all ? "&all=1" : ""}`,
}));
vi.mock("@/lib/request-guards", () => ({
  isSameOrigin: (headers: Headers) =>
    headers.get("origin") === "https://account.test",
}));

import { POST } from "./route";

function post(origin: string | null = "https://account.test") {
  const headers = new Headers();
  if (origin) headers.set("origin", origin);
  return POST(
    new Request("https://account.test/auth/logout-all", {
      method: "POST",
      headers,
    })
  );
}

beforeEach(() => vi.clearAllMocks());

describe("account logout-all", () => {
  it("ends every app's session and says all apps only on success", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    const response = await post();
    expect(logoutAllSessions).toHaveBeenCalledWith({}, "account-session");
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      "https://auth.barrels.test/signed-out?app=account&all=1"
    );
    expect(clearSessionCookieOnResponse).toHaveBeenCalledTimes(1);
  });

  it("does not claim all apps when the upstream call fails, but clears the cookie", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    logoutAllSessions.mockRejectedValueOnce(new Error("down"));
    const response = await post();
    expect(response.headers.get("location")).toBe(
      "https://auth.barrels.test/signed-out?app=account"
    );
    expect(clearSessionCookieOnResponse).toHaveBeenCalledTimes(1);
  });

  it("does not claim all apps when there is no session cookie", async () => {
    readSessionCookie.mockResolvedValue(null);
    const response = await post();
    expect(logoutAllSessions).not.toHaveBeenCalled();
    expect(response.headers.get("location")).toBe(
      "https://auth.barrels.test/signed-out?app=account"
    );
  });

  it("refuses a cross-origin or origin-less post and ends nothing", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    for (const origin of ["https://evil.barrels.test", null]) {
      const response = await post(origin);
      expect(response.status).toBe(403);
    }
    expect(logoutAllSessions).not.toHaveBeenCalled();
    expect(clearSessionCookieOnResponse).not.toHaveBeenCalled();
  });
});
