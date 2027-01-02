import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const readSessionCookie = vi.fn();
const exchangeSessionForAccessToken = vi.fn();

vi.mock("@/lib/auth-config", () => ({
  getAuthConfig: () => ({ authApiBaseUrl: "http://fastapi.test" }),
}));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("@barrelsgd/auth/server", () => ({
  clearSessionCookieOnResponse: vi.fn(),
  exchangeSessionForAccessToken: (...args: unknown[]) =>
    exchangeSessionForAccessToken(...args),
  getRequestOrigin: () => "https://account.test",
  isSameOrigin: () => true,
  readSessionCookie: () => readSessionCookie(),
}));

import { DELETE, GET, PATCH, POST, PUT } from "./route";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function signedIn(upstream: Response) {
  readSessionCookie.mockResolvedValue("session-token");
  exchangeSessionForAccessToken.mockResolvedValue({ access_token: "access-1" });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(upstream));
}

function request(path: string) {
  return new NextRequest(`http://account.test${path}`, {
    headers: { host: "account.test" },
  });
}

describe("API proxy route: response caching", () => {
  it("marks a response with no Cache-Control as private, no-store", async () => {
    signedIn(Response.json({ id: "u1" }));

    const response = await GET(request("/api/v1/users/me"));

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });

  it("keeps a Cache-Control the upstream set", async () => {
    signedIn(
      new Response("{}", { headers: { "cache-control": "public, max-age=60" } })
    );

    const response = await GET(request("/api/v1/apps/public"));

    expect(response.headers.get("cache-control")).toBe("public, max-age=60");
  });

  it("passes a redirect through without following it", async () => {
    signedIn(Response.redirect("https://storage.test/photo.jpg", 307));

    const response = await GET(request("/api/v1/users/me/photo"));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      "https://storage.test/photo.jpg"
    );
  });
});

describe("API proxy route: two-step sign-in is missing", () => {
  // This app always gets its token, so the API itself refuses the call.
  it("passes the refusal on with its words", async () => {
    const detail =
      "Sign in again with your authenticator or recovery code before using privileged staff tools";
    signedIn(Response.json({ detail }, { status: 403 }));

    const response = await GET(request("/api/v1/auth/users/me"));

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ detail });
  });
});

describe("API proxy route: the download of your data", () => {
  const ANN = "11111111-1111-4111-8111-111111111111";
  const BEN = "22222222-2222-4222-8222-222222222222";

  function download(
    pageAccount: string | null,
    path = "export",
    format = "json",
    upstream = vi.fn().mockResolvedValue(Response.json({ sections: [] })),
    abort?: AbortSignal
  ) {
    readSessionCookie.mockResolvedValue("session-token");
    exchangeSessionForAccessToken.mockResolvedValue({
      access_token: "access-1",
      user: { id: ANN },
    });
    vi.stubGlobal("fetch", upstream);
    const headers = new Headers({
      host: "account.test",
      origin: "https://account.test",
    });
    if (pageAccount !== null) headers.set("x-page-account", pageAccount);
    const incoming = new NextRequest(
      `https://account.test/api/v1/auth/users/me/${path}`,
      {
        body: JSON.stringify({ format }),
        headers,
        method: "POST",
        signal: abort,
      }
    );
    return { response: POST(incoming), signal: incoming.signal, upstream };
  }

  it("is made for the account the page was opened for", async () => {
    const { response, upstream } = download(ANN);
    expect((await response).status).toBe(200);
    expect(upstream).toHaveBeenCalledOnce();
    // Ours, not the API's.
    expect(upstream.mock.calls[0]?.[1].headers.has("x-page-account")).toBe(
      false
    );
  });

  it.each([
    ["export", "AbortError", true],
    ["export", "TypeError", false],
    ["profile", "AbortError", false],
  ])("browser leaves %s, %s: quiet %s", async (path, name, quiet) => {
    const browser = new AbortController();
    const failure = Object.assign(new Error("stopped"), { name });
    const upstream = vi.fn().mockImplementation(() => {
      browser.abort();
      return Promise.reject(failure);
    });
    const { response } = download(ANN, path, "json", upstream, browser.signal);
    if (quiet) {
      expect((await response).status).toBe(499);
    } else {
      await expect(response).rejects.toBe(failure);
    }
  });

  it("only forwards cancellation for the exact export path", async () => {
    for (const format of ["json", "html"]) {
      const { response, upstream, signal } = download(ANN, "export", format);
      expect((await response).status).toBe(200);
      expect(upstream.mock.calls[0]?.[1].signal).toBe(signal);
    }
    for (const path of ["profile", "export/", "exports", "export/other"]) {
      const { response, upstream } = download(ANN, path);
      expect((await response).status).toBe(200);
      expect(upstream.mock.calls[0]?.[1].signal).toBeUndefined();
    }
  });

  it.each([
    [BEN, "another account is signed in now"],
    ["", "this page is out of date"],
    [null, "this page is out of date"],
  ])("is refused for a page of %j", async (pageAccount, why) => {
    const { response, upstream } = download(pageAccount);
    const refused = await response;
    expect(refused.status).toBe(412);
    expect(refused.headers.get("cache-control")).toBe("private, no-store");
    expect(await refused.json()).toEqual({
      code: "account_changed",
      detail: expect.stringContaining(`Nothing was done: ${why}`),
    });
    expect(upstream).not.toHaveBeenCalled();
  });

  it.each([
    ["DELETE", DELETE],
    ["PATCH", PATCH],
    ["POST", POST],
    ["PUT", PUT],
  ])("so is every other change: %s", async (method, handler) => {
    const { response, upstream } = download(ANN);
    await response;
    upstream.mockClear();
    const change = (account: string) =>
      handler(
        new NextRequest("https://account.test/api/v1/profile-images/me", {
          headers: {
            host: "account.test",
            origin: "https://account.test",
            "x-page-account": account,
          },
          method,
        })
      );
    expect((await change(BEN)).status).toBe(412);
    expect(upstream).not.toHaveBeenCalled();
    expect((await change(ANN)).status).toBe(200);
    expect(upstream).toHaveBeenCalledOnce();
  });
});
