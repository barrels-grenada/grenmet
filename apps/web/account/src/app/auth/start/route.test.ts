import { NextRequest } from "next/server";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
}));
vi.mock("@/lib/auth-config", () => ({
  getAuthConfig: () => ({
    appName: "account",
    authApiBaseUrl: "http://api.test",
    authApiPrefix: "/api/v1",
    authAppUrl: "https://auth.barrels.test",
    sessionCookieName: "account_session",
  }),
}));

import { GET } from "./route";

const ANN = "0b1f7c9e-0000-4000-8000-000000000002";
const BEN = "0b1f7c9e-0000-4000-8000-000000000003";
const SESSION = {
  access_token: "access",
  access_token_expires_at: "2030-01-01T00:00:00Z",
  session: {
    app_name: "account",
    client_type: "web",
    created_at: "2030-01-01T00:00:00Z",
    expires_at: "2030-02-01T00:00:00Z",
    id: "0b1f7c9e-0000-4000-8000-000000000001",
    ip_address: null,
    last_used_at: "2030-01-01T00:00:00Z",
    revoked_at: null,
    updated_at: "2030-01-01T00:00:00Z",
    user_agent: null,
    user_id: ANN,
  },
  session_expires_at: "2030-02-01T00:00:00Z",
  session_token: "open",
  token_type: "bearer",
  user: {
    email: "ann@example.com",
    full_name: "Ann",
    id: ANN,
    is_active: true,
    is_superuser: false,
  },
};

afterEach(() => vi.restoreAllMocks());

/** Where a link that names `account` leads, with this app open for Ann. */
async function visit(account: string) {
  vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
    Response.json(SESSION)
  );
  const response = await GET(
    new NextRequest(
      `https://account.barrels.test/auth/start?account=${account}&returnTo=%2Fsecurity`,
      {
        headers: {
          cookie: "account_session=open",
          host: "account.barrels.test",
        },
      }
    )
  );
  const to = new URL(response.headers.get("location") ?? "");
  return {
    cookies: response.headers.getSetCookie().length,
    to: to.origin + to.pathname,
  };
}

it("keeps the session that is open for the person in the link", async () => {
  expect(await visit(ANN)).toEqual({
    cookies: 0,
    to: "https://account.barrels.test/security",
  });
});

it("signs in again for anybody else", async () => {
  expect(await visit(BEN)).toEqual({
    cookies: 1,
    to: "https://auth.barrels.test/continue",
  });
});
