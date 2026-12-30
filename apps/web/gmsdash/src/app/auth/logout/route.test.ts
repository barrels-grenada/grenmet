vi.mock("server-only", () => ({}));

import { beforeEach, describe, expect, it, vi } from "vitest";

const readSessionCookie = vi.hoisted(() => vi.fn());
const signOutOfBrowser = vi.hoisted(() => vi.fn());
const reportError = vi.hoisted(() => vi.fn());
const refuseSignOutOfOther = vi.hoisted(() => vi.fn());
vi.mock("@/lib/report-error", () => ({ reportError }));
vi.mock("@barrelsgd/auth/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@barrelsgd/auth/server")>()),
  readSessionCookie,
  signOutOfBrowser,
  refuseSignOutOfOther,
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
    signOutOfBrowser.mockReset().mockResolvedValue({ ended: true });
    refuseSignOutOfOther.mockReset().mockResolvedValue(null);
  });

  it("signs out a same-origin POST", async () => {
    const response = await post("https://app.barrels.test");
    expect(response.status).toBe(303);
    expect(signOutOfBrowser).toHaveBeenCalledOnce();
  });

  it("reports a sign-out that was not confirmed", async () => {
    const error = new Error("no answer");
    signOutOfBrowser.mockResolvedValue({ ended: false, error });
    expect((await post("https://app.barrels.test")).status).toBe(303);
    expect(reportError).toHaveBeenCalledWith(error, "gmsdash-logout");
  });

  it("ends nothing for a page that was opened for another account", async () => {
    refuseSignOutOfOther.mockResolvedValue(
      new Response("Nobody was signed out", { status: 409 })
    );
    expect((await post("https://app.barrels.test")).status).toBe(409);
    expect(signOutOfBrowser).not.toHaveBeenCalled();
  });

  it("refuses a POST from another barrels.gd host", async () => {
    const response = await post("https://evil.barrels.test");
    expect(response.status).toBe(403);
    expect(signOutOfBrowser).not.toHaveBeenCalled();
  });

  it("refuses a POST with no Origin", async () => {
    const response = await post(null);
    expect(response.status).toBe(403);
    expect(signOutOfBrowser).not.toHaveBeenCalled();
  });
});
