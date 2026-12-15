import { describe, expect, it, vi } from "vitest";

const readSessionCookie = vi.hoisted(() => vi.fn());
const logoutSession = vi.hoisted(() => vi.fn());
const clearSessionCookieOnResponse = vi.hoisted(() => vi.fn());
vi.mock("@barrelsgd/auth/server", () => ({
  readSessionCookie,
  logoutSession,
  clearSessionCookieOnResponse,
  getRequestOrigin: (headers: Headers) =>
    `https://${headers.get("host") ?? "localhost"}`,
}));
vi.mock("@/lib/auth-config", () => ({ getAuthConfig: () => ({}) }));

import { POST } from "./route";

function post() {
  return POST(
    new Request("http://internal/auth/logout", {
      method: "POST",
      headers: { host: "bookings.example.test" },
    })
  );
}

describe("bookings logout", () => {
  it("ends this app's session and stays on Bookings' own public home", async () => {
    readSessionCookie.mockResolvedValue("bookings-session");
    const response = await post();
    expect(logoutSession).toHaveBeenCalledWith({}, "bookings-session");
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      "https://bookings.example.test/"
    );
    expect(clearSessionCookieOnResponse).toHaveBeenCalledTimes(1);
  });

  it("still lands on the home when the upstream call fails", async () => {
    readSessionCookie.mockResolvedValue("bookings-session");
    logoutSession.mockRejectedValueOnce(new Error("expired"));
    const response = await post();
    expect(response.headers.get("location")).toBe(
      "https://bookings.example.test/"
    );
    expect(clearSessionCookieOnResponse).toHaveBeenCalled();
  });
});
