import { beforeEach, describe, expect, it, vi } from "vitest";

const readSessionCookie = vi.hoisted(() => vi.fn());
const logoutSession = vi.hoisted(() => vi.fn());
const clearSessionCookieOnResponse = vi.hoisted(() => vi.fn());
const refuseSignOutOfOther = vi.hoisted(() => vi.fn());
vi.mock("@barrelsgd/auth/server", () => ({
  readSessionCookie,
  logoutSession,
  clearSessionCookieOnResponse,
  refuseSignOutOfOther,
}));
vi.mock("@/lib/auth-config", () => ({
  getAuthConfig: () => ({}),
  getSignedOutUrl: () => "https://auth.barrels.test/signed-out?app=account",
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
    new Request("https://account.test/auth/logout", {
      method: "POST",
      headers,
    })
  );
}

beforeEach(() => vi.clearAllMocks());

describe("account logout", () => {
  it("ends the sign-in of this device and redirects to the signed-out page", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    const response = await post();
    expect(logoutSession).toHaveBeenCalledWith({}, "account-session");
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      "https://auth.barrels.test/signed-out?app=account"
    );
    expect(clearSessionCookieOnResponse).toHaveBeenCalledTimes(1);
  });

  it("ends nothing for a page that was opened for another account", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    refuseSignOutOfOther.mockResolvedValueOnce(
      new Response("Nobody was signed out", { status: 409 })
    );
    expect((await post()).status).toBe(409);
    expect(logoutSession).not.toHaveBeenCalled();
    expect(clearSessionCookieOnResponse).not.toHaveBeenCalled();
  });

  it("refuses a cross-origin or origin-less post and ends nothing", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    for (const origin of ["https://evil.barrels.test", null]) {
      const response = await post(origin);
      expect(response.status).toBe(403);
    }
    expect(logoutSession).not.toHaveBeenCalled();
    expect(clearSessionCookieOnResponse).not.toHaveBeenCalled();
  });
});
