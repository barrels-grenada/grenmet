import { afterEach, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => new Map(),
  headers: async () => new Headers(),
}));
vi.mock("@/lib/auth-config", () => ({
  getAuthConfig: () => ({
    authApiBaseUrl: "https://api.example.test",
    authApiPrefix: "/api/v1",
    sessionCookieName: "session",
  }),
}));

import { readMyAccess } from "./server-session";

afterEach(() => vi.unstubAllGlobals());

it("reads the rights of the person whose token it is given", async () => {
  const sent = vi.fn(
    async (_url: string | URL | Request, _init?: RequestInit) =>
      Response.json({
        is_superuser: false,
        permission_keys: ["janitorial.view"],
        role_names: [],
      })
  );
  vi.stubGlobal("fetch", sent);

  expect((await readMyAccess("token-one")).permission_keys).toEqual([
    "janitorial.view",
  ]);
  const [url, init] = sent.mock.calls[0] ?? [];
  expect(String(url)).toBe("https://api.example.test/api/v1/auth/access/me");
  expect(new Headers(init?.headers).get("authorization")).toBe(
    "Bearer token-one"
  );
});
