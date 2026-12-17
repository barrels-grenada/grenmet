vi.mock("server-only", () => ({}));

import { beforeEach, describe, expect, it, vi } from "vitest";

const readSessionCookie = vi.hoisted(() => vi.fn());
const logoutSession = vi.hoisted(() => vi.fn());
vi.mock("@barrelsgd/auth/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@barrelsgd/auth/server")>()),
  readSessionCookie,
  logoutSession,
  clearSessionCookieOnResponse: vi.fn(),
}));
vi.mock("@/lib/auth-config", () => ({
  getAuthConfig: () => ({}),
  getSignedOutUrl: () => "https://auth.barrels.test/signed-out",
}));

import { POST } from "./route";

function post(origin: string | null) {
  const headers = new Headers({ host: "app.barrels.test" });
  if (origin) headers.set("origin", origin);
  return POST(
    new Request("http://app:3000/auth/logout", { method: "POST", headers })
  );
}

describe("logout", () => {
  beforeEach(() => {
    readSessionCookie.mockReset().mockResolvedValue("session-token");
    logoutSession.mockReset();
  });

  it("signs out a same-origin POST", async () => {
    const response = await post("https://app.barrels.test");
    expect(response.status).toBe(303);
    expect(logoutSession).toHaveBeenCalledOnce();
  });

  it("refuses a POST from another barrels.gd host", async () => {
    const response = await post("https://evil.barrels.test");
    expect(response.status).toBe(403);
    expect(logoutSession).not.toHaveBeenCalled();
  });

  it("refuses a POST with no Origin", async () => {
    const response = await post(null);
    expect(response.status).toBe(403);
    expect(logoutSession).not.toHaveBeenCalled();
  });
});
