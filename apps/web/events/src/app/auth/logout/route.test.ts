import { beforeEach, describe, expect, it, vi } from "vitest";

const readSessionCookie = vi.hoisted(() => vi.fn());
const logoutSession = vi.hoisted(() => vi.fn());
const clearSessionCookie = vi.hoisted(() => vi.fn());
vi.mock("@barrelsgd/auth/server", () => ({
  readSessionCookie,
  logoutSession,
  clearSessionCookie,
  isSameOrigin: (headers: Headers) =>
    headers.get("origin") === "https://events.test",
}));
vi.mock("@/lib/auth-config", () => ({ authConfig: {} }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

import { POST } from "./route";

function post(origin: string | null = "https://events.test") {
  const headers = new Headers();
  if (origin) headers.set("origin", origin);
  return POST(
    new Request("https://events.test/auth/logout", { method: "POST", headers })
  );
}

beforeEach(() => vi.clearAllMocks());

describe("events logout", () => {
  it("ends this app's session and clears the cookie", async () => {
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
});
