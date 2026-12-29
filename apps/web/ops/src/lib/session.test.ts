import { expect, it, vi } from "vitest";

const exchange = vi.hoisted(() => vi.fn());
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/auth-config", () => ({ getAuthConfig: () => "config" }));
vi.mock("@barrelsgd/auth/server", () => ({
  exchangeSessionForAccessToken: exchange,
  readSessionCookie: () => Promise.resolve("secret"),
}));

import { getSession, getSessionForPoll } from "./session";

it.each([
  [getSession, false],
  [getSessionForPoll, true],
])(
  "counts a page as activity, and a poll not (%o)",
  async (read, background) => {
    exchange.mockResolvedValue({
      access_token: "token",
      user: { email: "a@b.test", full_name: "Ada", id: "a1", is_active: true },
    });
    expect(await read()).toMatchObject({ accessToken: "token", userId: "a1" });
    expect(exchange).toHaveBeenLastCalledWith("config", "secret", {
      background,
    });
  }
);
