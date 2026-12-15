import { describe, expect, it, vi } from "vitest";

const readSessionCookie = vi.hoisted(() => vi.fn());
const logoutAllSessions = vi.hoisted(() => vi.fn());
vi.mock("@barrelsgd/auth/server", () => ({
  readSessionCookie,
  logoutAllSessions,
  clearSessionCookieOnResponse: vi.fn(),
}));
vi.mock("@/lib/auth-config", () => ({
  getAuthConfig: () => ({}),
  getSignedOutUrl: ({ all }: { all?: boolean } = {}) =>
    `https://auth.barrels.test/signed-out?app=account${all ? "&all=1" : ""}`,
}));

import { POST } from "./route";

describe("account logout-all", () => {
  it("ends every app's session and says it signed out of all apps", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    const response = await POST();
    expect(logoutAllSessions).toHaveBeenCalledWith({}, "account-session");
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      "https://auth.barrels.test/signed-out?app=account&all=1"
    );
  });

  it("still lands on the signed-out page when the upstream call fails", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    logoutAllSessions.mockRejectedValueOnce(new Error("expired"));
    const response = await POST();
    expect(response.status).toBe(303);
  });
});
