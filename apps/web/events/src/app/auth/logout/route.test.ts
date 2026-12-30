import { beforeEach, describe, expect, it, vi } from "vitest";

const readSessionCookie = vi.hoisted(() => vi.fn());
const logoutSession = vi.hoisted(() => vi.fn());
const clearSessionCookie = vi.hoisted(() => vi.fn());
const clearSessionCookieOnResponse = vi.hoisted(() => vi.fn());
vi.mock("@barrelsgd/auth/server", () => ({
  readSessionCookie,
  logoutSession,
  clearSessionCookie,
  clearSessionCookieOnResponse,
  getRequestOrigin: () => "https://events.test",
  isSameOrigin: (headers: Headers) =>
    headers.get("origin") === "https://events.test",
}));
vi.mock("@/lib/auth-config", () => ({ authConfig: {} }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

import { POST } from "./route";

function post(
  origin: string | null = "https://events.test",
  contentType: string | null = null
) {
  const headers = new Headers();
  if (origin) headers.set("origin", origin);
  if (contentType) headers.set("content-type", contentType);
  return POST(
    new Request("https://events.test/auth/logout", { method: "POST", headers })
  );
}

beforeEach(() => vi.clearAllMocks());

describe("events logout", () => {
  it("signs out of this device and clears the cookie", async () => {
    readSessionCookie.mockResolvedValue("events-session");
    const response = await post();
    expect(logoutSession).toHaveBeenCalledWith({}, "events-session");
    expect(response.status).toBe(200);
    expect(clearSessionCookie).toHaveBeenCalledTimes(1);
  });

  it("refuses a cross-origin or origin-less post and ends nothing", async () => {
    readSessionCookie.mockResolvedValue("events-session");
    for (const origin of ["https://evil.barrels.test", null]) {
      const response = await post(origin);
      expect(response.status).toBe(403);
    }
    expect(logoutSession).not.toHaveBeenCalled();
    expect(clearSessionCookie).not.toHaveBeenCalled();
  });

  it("sends a form post (the shell's Sign out) home with a 303 and clears the cookie on it", async () => {
    readSessionCookie.mockResolvedValue("events-session");
    const response = await post(
      "https://events.test",
      "application/x-www-form-urlencoded"
    );
    expect(logoutSession).toHaveBeenCalledWith({}, "events-session");
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("https://events.test/");
    expect(clearSessionCookieOnResponse).toHaveBeenCalledTimes(1);
    expect(clearSessionCookie).not.toHaveBeenCalled();
  });

  it("still refuses a cross-origin form post", async () => {
    const response = await post(
      "https://evil.barrels.test",
      "application/x-www-form-urlencoded"
    );
    expect(response.status).toBe(403);
    expect(logoutSession).not.toHaveBeenCalled();
  });
});
