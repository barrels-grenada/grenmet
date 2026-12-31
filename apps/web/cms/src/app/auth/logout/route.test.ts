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
vi.mock("../../../lib/report-error", () => ({ reportError }));
vi.mock("../../../lib/auth-config", () => ({
  getAuthConfig: () => ({
    appName: "cms",
    sessionCookieName: "session",
    authAppUrl: "https://auth.barrels.test",
    authApiBaseUrl: "https://api.barrels.test",
    authApiPrefix: "/api/v1",
  }),
  getSignedOutUrl: () => "https://auth.barrels.test/signed-out",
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

const post = (
  headers: Record<string, string> = { origin: "https://cms.barrels.test" }
) =>
  POST(
    new Request("https://cms.barrels.test/auth/logout", {
      headers: { host: "cms.barrels.test", ...headers },
      method: "POST",
    })
  );

describe("POST /auth/logout", () => {
  it("warns the person when the browser sign-out was not confirmed", async () => {
    const error = new Error("offline");
    vi.mocked(fetch).mockRejectedValue(error);
    const response = await post();
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      "https://auth.barrels.test/signed-out?app=cms&done=not-ended"
    );
    expect(response.headers.get("set-cookie")).toContain("session=;");
    expect(reportError).toHaveBeenCalledWith(error, "cms-logout");
  });
  it("ends the CMS session and lands on the auth signed-out page", async () => {
    const response = await post();
    expect(fetch).toHaveBeenCalledOnce();
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      "https://auth.barrels.test/signed-out"
    );
    expect(response.headers.get("set-cookie")).toContain("session=;");
  });

  it("still clears the cookie when the upstream session is gone", async () => {
    vi.mocked(fetch).mockImplementation(
      async () => new Response(null, { status: 401 })
    );
    expect((await post()).status).toBe(303);
  });

  it("ends nothing for a page that was opened for another account", async () => {
    refuseSignOutOfOther.mockResolvedValueOnce(
      new Response("Nobody was signed out", { status: 409 })
    );
    expect((await post()).status).toBe(409);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("refuses cross-site posts", async () => {
    const response = await post({ origin: "https://evil.test" });
    expect(response.status).toBe(403);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("refuses a post with no Origin header", async () => {
    const response = await post({});
    expect(response.status).toBe(403);
    expect(fetch).not.toHaveBeenCalled();
  });
});
