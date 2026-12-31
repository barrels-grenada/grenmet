import { beforeEach, describe, expect, it, vi } from "vitest";

const FAILED =
  "https://auth.example.test/signed-out?app=bookings&done=not-ended";
const CHECK = "https://auth.example.test/signed-out?app=bookings";
const readSessionCookie = vi.hoisted(() => vi.fn());
const signOutOfBrowser = vi.hoisted(() => vi.fn());
const refuseSignOutOfOther = vi.hoisted(() => vi.fn());
const reportError = vi.hoisted(() => vi.fn());
const clearSessionCookieOnResponse = vi.hoisted(() => vi.fn());
vi.mock("@barrelsgd/auth/server", () => ({
  readSessionCookie,
  signOutOfBrowser,
  refuseSignOutOfOther,
  clearSessionCookieOnResponse,
  isSameOrigin: (headers: Headers) =>
    headers.get("origin") === "https://bookings.example.test",
  getRequestOrigin: (headers: Headers) =>
    `https://${headers.get("host") ?? "localhost"}`,
}));
vi.mock("@/lib/report-error", () => ({ reportError }));
vi.mock("@/lib/auth-config", () => ({
  getAuthConfig: () => ({}),
  getSignedOutUrl: () => CHECK,
  getSignOutFailedUrl: () => FAILED,
}));

import { POST } from "./route";

function post(origin: string | null = "https://bookings.example.test") {
  return POST(
    new Request("http://internal/auth/logout", {
      method: "POST",
      headers: {
        host: "bookings.example.test",
        ...(origin ? { origin } : {}),
      },
    })
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  readSessionCookie.mockResolvedValue("bookings-session");
  signOutOfBrowser.mockResolvedValue({ ended: true });
});

describe("bookings logout", () => {
  it("signs out of this device and stays on Bookings' own public home", async () => {
    const response = await post();
    expect(signOutOfBrowser).toHaveBeenCalledWith({}, "bookings-session");
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      "https://bookings.example.test/"
    );
    expect(clearSessionCookieOnResponse).toHaveBeenCalledTimes(1);
  });

  it("goes to the page that says so when the sign-out was not confirmed", async () => {
    const error = new Error("no answer");
    signOutOfBrowser.mockResolvedValue({ ended: false, error });
    const response = await post();
    expect(response.headers.get("location")).toBe(FAILED);
    expect(reportError).toHaveBeenCalledWith(error, "bookings-logout");
    expect(clearSessionCookieOnResponse).toHaveBeenCalled();
  });

  it("asks auth's page when this app had no sign-in left to end", async () => {
    readSessionCookie.mockResolvedValue(null);
    const response = await post();
    expect(response.headers.get("location")).toBe(CHECK);
    expect(signOutOfBrowser).not.toHaveBeenCalled();
  });

  it("ends nothing for a page that was opened for another account", async () => {
    refuseSignOutOfOther.mockResolvedValueOnce(
      new Response("Nobody was signed out", { status: 409 })
    );
    expect((await post()).status).toBe(409);
    expect(signOutOfBrowser).not.toHaveBeenCalled();
    expect(clearSessionCookieOnResponse).not.toHaveBeenCalled();
  });

  it("refuses a cross-origin or origin-less post and ends nothing", async () => {
    for (const origin of ["https://evil.example.test", null]) {
      const response = await post(origin);
      expect(response.status).toBe(403);
    }
    expect(signOutOfBrowser).not.toHaveBeenCalled();
    expect(clearSessionCookieOnResponse).not.toHaveBeenCalled();
  });
});
