import { afterEach, describe, expect, it, vi } from "vitest";

const readSessionCookie = vi.hoisted(() => vi.fn());
const logoutAllSessions = vi.hoisted(() => vi.fn());
vi.mock("../../../lib/auth-config", () => ({
  getAuthConfig: () => ({ authAppUrl: "https://auth.barrels.test" }),
}));
vi.mock("@barrelsgd/auth/server", () => ({
  clearSessionCookieOnResponse: vi.fn(),
  logoutAllSessions,
  readSessionCookie,
}));

vi.mock("../../../lib/request-guards", () => ({
  isSameOrigin: (headers: Headers) =>
    headers.get("origin") === "https://cms.barrels.test",
}));

import { POST } from "./route";

afterEach(() => vi.resetAllMocks());

describe("POST /auth/logout-all", () => {
  it("ends every session and lands on the signed-out-everywhere page", async () => {
    readSessionCookie.mockResolvedValue("cms-session");
    const response = await POST(
      new Request("https://cms.barrels.test/auth/logout-all", {
        headers: { origin: "https://cms.barrels.test" },
        method: "POST",
      })
    );
    expect(logoutAllSessions).toHaveBeenCalledWith(
      { authAppUrl: "https://auth.barrels.test" },
      "cms-session"
    );
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      "https://auth.barrels.test/signed-out?all=1"
    );
  });

  const sameOriginPost = () =>
    POST(
      new Request("https://cms.barrels.test/auth/logout-all", {
        headers: { origin: "https://cms.barrels.test" },
        method: "POST",
      })
    );

  it("does not claim every session ended when the API call fails", async () => {
    readSessionCookie.mockResolvedValue("cms-session");
    logoutAllSessions.mockRejectedValue(new Error("down"));
    const response = await sameOriginPost();
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      "https://auth.barrels.test/signed-out"
    );
  });

  it("does not claim every session ended when there is no session cookie", async () => {
    readSessionCookie.mockResolvedValue(null);
    const response = await sameOriginPost();
    expect(logoutAllSessions).not.toHaveBeenCalled();
    expect(response.headers.get("location")).toBe(
      "https://auth.barrels.test/signed-out"
    );
  });

  it.each([
    ["a foreign Origin", { origin: "https://evil.test" }],
    ["no Origin", {}],
  ])("refuses a post with %s", async (_label, headers) => {
    const response = await POST(
      new Request("https://cms.barrels.test/auth/logout-all", {
        headers,
        method: "POST",
      })
    );
    expect(response.status).toBe(403);
    expect(logoutAllSessions).not.toHaveBeenCalled();
  });
});
