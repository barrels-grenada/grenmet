import { beforeEach, describe, expect, it, vi } from "vitest";

const FAILED = "https://auth.test/signed-out?app=events&done=not-ended";
const CHECK = "https://auth.test/signed-out?app=events";
const PAGE = "text/html,application/xhtml+xml";
const readSessionCookie = vi.hoisted(() => vi.fn());
const signOutOfBrowser = vi.hoisted(() => vi.fn());
const refuseSignOutOfOther = vi.hoisted(() => vi.fn());
const clearSessionCookieOnResponse = vi.hoisted(() => vi.fn());
vi.mock("@barrelsgd/auth/server", () => ({
  readSessionCookie,
  signOutOfBrowser,
  refuseSignOutOfOther,
  clearSessionCookieOnResponse,
  getRequestOrigin: () => "https://events.test",
  isSameOrigin: (headers: Headers) =>
    headers.get("origin") === "https://events.test",
}));
vi.mock("@/lib/auth-config", () => ({
  authConfig: {},
  getSignedOutUrl: () => CHECK,
  getSignOutFailedUrl: () => FAILED,
}));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

import { POST } from "./route";

function post(origin: string | null = "https://events.test", accept = "*/*") {
  const headers = new Headers({ accept });
  if (origin) headers.set("origin", origin);
  return POST(
    new Request("https://events.test/auth/logout", { method: "POST", headers })
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  readSessionCookie.mockResolvedValue("events-session");
  signOutOfBrowser.mockResolvedValue({ ended: true });
});

describe("events logout", () => {
  it("signs out of this device and clears the cookie", async () => {
    const response = await post();
    expect(signOutOfBrowser).toHaveBeenCalledWith({}, "events-session");
    expect(response.status).toBe(200);
    expect(clearSessionCookieOnResponse).toHaveBeenCalledTimes(1);
  });

  it("refuses a cross-origin or origin-less post and ends nothing", async () => {
    for (const origin of ["https://evil.barrels.test", null]) {
      const response = await post(origin);
      expect(response.status).toBe(403);
    }
    expect(signOutOfBrowser).not.toHaveBeenCalled();
    expect(clearSessionCookieOnResponse).not.toHaveBeenCalled();
  });

  it("sends a form post (the shell's Sign out) home with a 303 and clears the cookie on it", async () => {
    const response = await post("https://events.test", PAGE);
    expect(signOutOfBrowser).toHaveBeenCalledWith({}, "events-session");
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("https://events.test/");
    expect(clearSessionCookieOnResponse).toHaveBeenCalledTimes(1);
  });

  it("says that a sign-out was not confirmed, and the button can try again", async () => {
    signOutOfBrowser.mockResolvedValue({ ended: false, error: new Error("x") });
    expect((await post()).status).toBe(502);
    expect(clearSessionCookieOnResponse).not.toHaveBeenCalled();

    const page = await post("https://events.test", PAGE);
    expect(page.headers.get("location")).toBe(FAILED);
    expect(clearSessionCookieOnResponse).toHaveBeenCalledTimes(1);
  });

  it("asks auth's page when this app had no sign-in left to end", async () => {
    readSessionCookie.mockResolvedValue(null);
    const page = await post("https://events.test", PAGE);
    expect(page.headers.get("location")).toBe(CHECK);
    expect(await (await post()).json()).toEqual({ check: CHECK, ok: true });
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

  it("still refuses a cross-origin form post", async () => {
    const response = await post("https://evil.barrels.test", PAGE);
    expect(response.status).toBe(403);
    expect(signOutOfBrowser).not.toHaveBeenCalled();
  });
});
