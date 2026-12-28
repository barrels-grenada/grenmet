import { beforeEach, describe, expect, it, vi } from "vitest";

const readSessionCookie = vi.hoisted(() => vi.fn());
const logoutSession = vi.hoisted(() => vi.fn());
const refuseSignOutOfOther = vi.hoisted(() => vi.fn());
const clearSessionCookieOnResponse = vi.hoisted(() => vi.fn());
vi.mock("@barrelsgd/auth/server", () => ({
  readSessionCookie,
  logoutSession,
  refuseSignOutOfOther,
  clearSessionCookieOnResponse,
  isSameOrigin: (headers: Headers) =>
    headers.get("origin") === "https://admin.test",
}));
vi.mock("@/lib/auth-config", () => ({
  getAuthConfig: () => ({}),
  getSignedOutUrl: () => "https://auth.barrels.test/signed-out?app=admin",
}));

import { POST } from "./route";

function post(origin: string | null = "https://admin.test") {
  const headers = new Headers();
  if (origin) headers.set("origin", origin);
  return POST(
    new Request("https://admin.test/auth/logout", { method: "POST", headers })
  );
}

beforeEach(() => vi.clearAllMocks());

describe("admin logout", () => {
  it("ends this console's session and redirects to the signed-out page", async () => {
    readSessionCookie.mockResolvedValue("admin-session");
    const response = await post();
    expect(logoutSession).toHaveBeenCalledWith({}, "admin-session");
    expect(response.status).toBe(303);
    expect(clearSessionCookieOnResponse).toHaveBeenCalledTimes(1);
  });

  it("ends nothing for a page that was opened for another account", async () => {
    refuseSignOutOfOther.mockResolvedValueOnce(
      new Response("Nobody was signed out", { status: 409 })
    );
    const response = await post();
    expect(response.status).toBe(409);
    expect(logoutSession).not.toHaveBeenCalled();
  });

  it("refuses a cross-origin or origin-less post and ends nothing", async () => {
    readSessionCookie.mockResolvedValue("admin-session");
    for (const origin of ["https://evil.barrels.test", null]) {
      const response = await post(origin);
      expect(response.status).toBe(403);
    }
    expect(logoutSession).not.toHaveBeenCalled();
    expect(clearSessionCookieOnResponse).not.toHaveBeenCalled();
  });
});
