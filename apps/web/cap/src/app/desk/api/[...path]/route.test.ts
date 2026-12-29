import { AuthApiError } from "@barrelsgd/auth";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({
  clearSessionCookieOnResponse: vi.fn(),
  exchangeSessionForAccessToken: vi.fn(),
  readSessionCookie: vi.fn(() => Promise.resolve("secret")),
}));
vi.mock("server-only", () => ({}));
vi.mock("@barrelsgd/auth/server", async (original) => ({
  ...(await original<typeof import("@barrelsgd/auth/server")>()),
  ...auth,
}));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

import { GET } from "./route";

const ID = "5c0f2f44-9d1c-4d55-8f3c-3f5e5f1f0a11";
const read = () =>
  GET(new NextRequest(`https://warnings.test/desk/api/v1/cap/alerts/${ID}`));

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllGlobals());

describe.each([
  ["session_locked", 0],
  ["session_expired", 1],
])("a session refused with %s", (code, times) => {
  it("at the exchange", async () => {
    auth.exchangeSessionForAccessToken.mockRejectedValue(
      new AuthApiError(401, "Refused.", [], code)
    );
    expect((await read()).status).toBe(401);
    expect(auth.clearSessionCookieOnResponse).toHaveBeenCalledTimes(times);
  });

  it("by the API", async () => {
    auth.exchangeSessionForAccessToken.mockResolvedValue({
      access_token: "token",
      user: { id: ID },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(Response.json({ code }, { status: 401 })))
    );
    const response = await read();
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ code });
    expect(auth.clearSessionCookieOnResponse).toHaveBeenCalledTimes(times);
  });
});
