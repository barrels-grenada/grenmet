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
  readSessionCookie: () => readSessionCookie(),
}));

import { GET } from "./route";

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
