import { AuthApiError } from "@barrelsgd/auth";
import type * as AuthServer from "@barrelsgd/auth/server";
import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  clear: vi.fn(),
  logoutAll: vi.fn(),
  accountId: vi.fn(),
  read: vi.fn(),
  report: vi.fn(),
  sameOrigin: vi.fn(),
}));

vi.mock("@barrelsgd/auth/server", async (importOriginal) => ({
  getRequestOrigin: (await importOriginal<typeof AuthServer>())
    .getRequestOrigin,
  clearSessionCookieOnResponse: mocks.clear,
  logoutAllSessions: mocks.logoutAll,
  readSessionCookie: mocks.read,
  sessionAccountId: mocks.accountId,
}));
vi.mock("@/lib/auth-config", () => ({
  getAuthConfig: () => ({ sessionCookieName: "account_session" }),
}));
vi.mock("@/lib/report-error", () => ({ reportError: mocks.report }));
vi.mock("@/lib/request-guards", () => ({ isSameOrigin: mocks.sameOrigin }));

import { POST } from "./route";

function request(returnTo?: string, account = "ann"): Request {
  const body = new URLSearchParams({ account });
  if (returnTo !== undefined) body.set("returnTo", returnTo);
  return new Request(
    "https://account.barrels.test/auth/reauth?returnTo=/evil",
    {
      body,
      method: "POST",
    }
  );
}

function returnPathOf(response: Response): string | null {
  const location = new URL(response.headers.get("location") ?? "");
  return location.searchParams.get("returnTo");
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.read.mockResolvedValue("session-token");
  mocks.accountId.mockResolvedValue("ann");
  mocks.logoutAll.mockResolvedValue(undefined);
  mocks.sameOrigin.mockReturnValue(true);
});

describe("POST /auth/reauth", () => {
  it.each([
    ["restarting sign-in", undefined, "/auth/start"],
    ["a failed sign-out", new Error("API down"), "/delete-account"],
  ])(
    "redirects %s to the public host, not the server's bind address",
    async (_case, failure, pathname) => {
      if (failure) mocks.logoutAll.mockRejectedValue(failure);
      const response = await POST(
        new Request("https://0.0.0.0:3018/auth/reauth", {
          body: new URLSearchParams({ account: "ann" }),
          headers: { host: "account.barrels.test" },
          method: "POST",
        })
      );
      const location = new URL(response.headers.get("location") ?? "");
      expect(location.origin).toBe("https://account.barrels.test");
      expect(location.pathname).toBe(pathname);
    }
  );

  it("refuses a request from another origin and changes nothing", async () => {
    mocks.sameOrigin.mockReturnValue(false);
    const response = await POST(request());
    expect(response.status).toBe(403);
    expect(mocks.logoutAll).not.toHaveBeenCalled();
    expect(mocks.clear).not.toHaveBeenCalled();
  });

  it("ends every session, clears the cookie and restarts sign-in for the delete page", async () => {
    const response = await POST(request());
    expect(response.status).toBe(303);
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.pathname).toBe("/auth/start");
    // A fixed return path: the request's own query is ignored.
    expect(location.searchParams.get("returnTo")).toBe("/delete-account");
    // Auth asks when somebody else is signed in there.
    expect(location.searchParams.get("account")).toBe("ann");
    expect(mocks.logoutAll).toHaveBeenCalledWith(
      expect.anything(),
      "session-token"
    );
    expect(mocks.clear).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(NextResponse)
    );
  });

  it("still restarts sign-in when the session has already ended", async () => {
    mocks.logoutAll.mockRejectedValue(
      new AuthApiError(401, "Invalid or expired session")
    );
    const response = await POST(request());
    expect(response.status).toBe(303);
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.pathname).toBe("/auth/start");
    expect(mocks.report).not.toHaveBeenCalled();
    expect(mocks.clear).toHaveBeenCalledTimes(1);
  });

  it.each(["/notifications", "/security", "/delete-account", "/your-data"])(
    "comes back to %s, a page that may ask for a fresh sign-in",
    async (path) => {
      // Staff whose session lacks the authenticator check (#2366): every
      // session ends, so the next sign-in asks for the authenticator again.
      const response = await POST(request(path));
      expect(response.status).toBe(303);
      expect(returnPathOf(response)).toBe(path);
      expect(mocks.logoutAll).toHaveBeenCalledTimes(1);
    }
  );

  it.each([
    "/evil",
    "https://evil.test/notifications",
    "//evil.test",
    "/notifications/../security?x=1",
    "",
  ])("ignores %j and goes back to the delete page", async (path) => {
    const response = await POST(request(path));
    expect(returnPathOf(response)).toBe("/delete-account");
  });

  it.each([
    ["/delete-account", "a server error", new AuthApiError(503, "Unavailable")],
    ["/delete-account", "a network failure", new TypeError("fetch failed")],
    ["/notifications", "a server error", new AuthApiError(503, "Unavailable")],
    ["/security", "a network failure", new TypeError("fetch failed")],
  ])(
    "keeps the session and goes back to %s with the notice after %s",
    async (path, _label, error) => {
      // Restarting sign-in here would hand the same old auth.barrels.gd sign-in
      // back and loop (#2365): stay signed in and say what happened.
      mocks.logoutAll.mockRejectedValue(error);
      const response = await POST(request(path));
      expect(response.status).toBe(303);
      const location = new URL(response.headers.get("location") ?? "");
      expect(location.pathname).toBe(path);
      expect(location.searchParams.get("notice")).toBe("sign-out-failed");
      expect(mocks.clear).not.toHaveBeenCalled();
      expect(mocks.report).toHaveBeenCalledWith(error, "account-reauth");
    }
  );

  it("restarts sign-in for the posted page when the session has already ended", async () => {
    mocks.logoutAll.mockRejectedValue(new AuthApiError(401, "Invalid session"));
    const response = await POST(request("/notifications"));
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.pathname).toBe("/auth/start");
    expect(location.searchParams.get("returnTo")).toBe("/notifications");
    expect(mocks.clear).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["another account is signed in now", "ben"],
    ["the form names no account", ""],
  ])("ends nothing and says so when %s", async (_, account) => {
    const response = await POST(request("/security", account));
    expect(response.status).toBe(303);
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.pathname).toBe("/security");
    expect(location.searchParams.get("notice")).toBe("account-changed");
    expect(mocks.logoutAll).not.toHaveBeenCalled();
    expect(mocks.clear).not.toHaveBeenCalled();
    expect(mocks.report).not.toHaveBeenCalled();
  });

  it("restarts sign-in without a sign-out when the session has ended", async () => {
    mocks.accountId.mockResolvedValue(null);
    const response = await POST(request("/security"));
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.pathname).toBe("/auth/start");
    expect(mocks.logoutAll).not.toHaveBeenCalled();
    expect(mocks.clear).toHaveBeenCalledTimes(1);
  });

  it("keeps the session when the auth service can't say who is signed in", async () => {
    mocks.accountId.mockRejectedValue(new AuthApiError(503, "Unavailable"));
    const response = await POST(request("/security"));
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.searchParams.get("notice")).toBe("sign-out-failed");
    expect(mocks.logoutAll).not.toHaveBeenCalled();
    expect(mocks.clear).not.toHaveBeenCalled();
  });

  it("falls back to the delete page for a body that is not a form", async () => {
    const response = await POST(
      new Request("https://account.barrels.test/auth/reauth", {
        body: "{not a form",
        headers: { "content-type": "multipart/form-data; boundary=x" },
        method: "POST",
      })
    );
    expect(response.status).toBe(303);
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.pathname).toBe("/delete-account");
    // It names no account, so nothing ends.
    expect(location.searchParams.get("notice")).toBe("account-changed");
    expect(mocks.logoutAll).not.toHaveBeenCalled();
  });

  it("skips the API when there is no cookie", async () => {
    mocks.read.mockResolvedValue(null);
    const response = await POST(request());
    expect(response.status).toBe(303);
    expect(mocks.logoutAll).not.toHaveBeenCalled();
  });
});
