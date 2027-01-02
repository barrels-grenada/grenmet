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
    appName: "barrels-admin",
    sessionCookieName: "session",
    authAppUrl: "https://auth.barrels.test",
    authApiBaseUrl: "https://api.barrels.test",
    authApiPrefix: "/api/v1",
  }),
  getSignedOutUrl: () =>
    "https://auth.barrels.test/signed-out?app=barrels-admin",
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

function post(origin: string | null = "https://admin.test") {
  const headers = new Headers({ host: "admin.test" });
  if (origin) headers.set("origin", origin);
  return POST(
    new Request("https://admin.test/auth/logout", { method: "POST", headers })
  );
}

describe("admin logout", () => {
  it("warns the person when the browser sign-out was not confirmed", async () => {
    const error = new Error("offline");
    vi.mocked(fetch).mockRejectedValue(error);
    const response = await post();
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      "https://auth.barrels.test/signed-out?app=barrels-admin&done=not-ended"
    );
    expect(response.headers.get("set-cookie")).toContain("session=;");
    expect(reportError).toHaveBeenCalledWith(error, "barrels-admin-logout");
  });
  it("ends this console's session and redirects to the signed-out page", async () => {
    const response = await post();
    expect(fetch).toHaveBeenCalledOnce();
    expect(response.status).toBe(303);
    expect(response.headers.get("set-cookie")).toContain("session=;");
  });

  it("ends nothing for a page that was opened for another account", async () => {
    refuseSignOutOfOther.mockResolvedValueOnce(
      new Response("Nobody was signed out", { status: 409 })
    );
    const response = await post();
    expect(response.status).toBe(409);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("refuses a cross-origin or origin-less post and ends nothing", async () => {
    for (const origin of ["https://evil.barrels.test", null]) {
      const response = await post(origin);
      expect(response.status).toBe(403);
    }
    expect(fetch).not.toHaveBeenCalled();
  });
});
