import { AuthApiError } from "@barrelsgd/auth";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const server = vi.hoisted(() => ({
  authApiFetch: vi.fn(),
  exchangeSessionForAccessToken: vi.fn(),
}));
const session = vi.hoisted(() => ({ readSessionCookie: vi.fn() }));
const reportError = vi.hoisted(() => vi.fn());
vi.mock("server-only", () => ({}));
vi.mock("@barrelsgd/auth/server", () => server);
vi.mock("@/lib/session", async () => ({
  isAuthApiError: (await import("@barrelsgd/auth")).isAuthApiError,
  readSessionCookie: session.readSessionCookie,
}));
vi.mock("@/lib/auth-config", () => ({
  getAuthConfig: () => ({
    authApiBaseUrl: "http://api:8000",
    authApiPrefix: "/api/v1",
  }),
}));
vi.mock("@/lib/report-error", () => ({ reportError }));
vi.mock("@/lib/env", () => ({
  env: { AUTH_APP_URL: "https://auth.barrels.gd", NODE_ENV: "production" },
}));

import { GET as getPhoto } from "./photo/route";
import { GET } from "./route";

const USER = {
  email: "keisha@example.com",
  full_name: "Keisha Baptiste",
  id: "account-id",
};

function ask(origin: string | null = "https://barrels.gd") {
  const headers = new Headers(origin ? { origin } : {});
  return GET(new NextRequest("https://auth.barrels.gd/who", { headers }));
}

beforeEach(() => {
  vi.resetAllMocks();
  session.readSessionCookie.mockResolvedValue("secret");
  server.exchangeSessionForAccessToken.mockResolvedValue({
    access_token: "bearer",
    user: USER,
  });
  server.authApiFetch.mockResolvedValue({});
});
afterEach(() => vi.unstubAllGlobals());

describe("GET /who", () => {
  it("tells the homepage the first name, initials and photo, and no more", async () => {
    const response = await ask();
    expect(await response.json()).toEqual({
      person: { initials: "KB", name: "Keisha", photo: true },
    });
    expect(response.headers.get("access-control-allow-origin")).toBe(
      "https://barrels.gd"
    );
    expect(response.headers.get("access-control-allow-credentials")).toBe(
      "true"
    );
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("vary")).toContain("Origin");
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("is no activity, so a public page cannot hold a sign-in open", async () => {
    await ask();
    expect(server.exchangeSessionForAccessToken).toHaveBeenCalledWith(
      expect.anything(),
      "secret",
      { background: true }
    );
  });

  it.each([null, "https://events.barrels.gd", "https://evil.example"])(
    "tells %s nothing and asks nobody",
    async (origin) => {
      const response = await ask(origin);
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ person: null });
      expect(response.headers.get("access-control-allow-origin")).toBeNull();
      expect(session.readSessionCookie).not.toHaveBeenCalled();
    }
  );

  it("answers nobody without a call when there is no cookie", async () => {
    session.readSessionCookie.mockResolvedValue(null);
    const response = await ask();
    expect(await response.json()).toEqual({ person: null });
    expect(server.exchangeSessionForAccessToken).not.toHaveBeenCalled();
  });

  it.each([401, 403, 422])("answers nobody after a %i", async (status) => {
    server.exchangeSessionForAccessToken.mockRejectedValue(
      new AuthApiError(status, "ended")
    );
    const response = await ask();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ person: null });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("reports an outage and shows nobody", async () => {
    server.exchangeSessionForAccessToken.mockRejectedValue(
      new AuthApiError(503, "down")
    );
    const response = await ask();
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ person: null });
    expect(reportError).toHaveBeenCalledOnce();
  });

  it("falls back to initials without a photo", async () => {
    server.authApiFetch.mockRejectedValue(new AuthApiError(404, "none"));
    expect(await (await ask()).json()).toEqual({
      person: { initials: "KB", name: "Keisha", photo: false },
    });
  });

  it.each([" ", "keisha", "Keisha "])(
    "gives away no part of the address when the name is '%s'",
    async (fullName) => {
      server.exchangeSessionForAccessToken.mockResolvedValue({
        access_token: "bearer",
        user: { ...USER, full_name: fullName },
      });
      expect(await (await ask()).json()).toEqual({
        person: { initials: "", name: "Your account", photo: true },
      });
    }
  );
});

describe("GET /who/photo", () => {
  function storage(image: Response, link?: Response) {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        link ?? Response.redirect("https://storage.example/photo?signed", 307)
      )
      .mockResolvedValueOnce(image);
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("streams the photo and sends the storage host no credentials", async () => {
    const fetchMock = storage(
      new Response("bytes", { headers: { "content-type": "image/webp" } })
    );
    const response = await getPhoto();
    expect(await response.text()).toBe("bytes");
    expect(response.headers.get("content-type")).toBe("image/webp");
    expect(response.headers.get("cross-origin-resource-policy")).toBe(
      "same-site"
    );
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ redirect: "manual" });
    expect(fetchMock.mock.calls[1]?.[1]).not.toHaveProperty("headers");
  });

  it("answers 404 when there is no photo", async () => {
    storage(new Response(), new Response(null, { status: 404 }));
    expect((await getPhoto()).status).toBe(404);
  });

  it("never passes on something that is not an image", async () => {
    storage(
      new Response("<script>", { headers: { "content-type": "text/html" } })
    );
    const response = await getPhoto();
    expect(response.status).toBe(503);
    expect(await response.text()).toBe("");
  });
});
