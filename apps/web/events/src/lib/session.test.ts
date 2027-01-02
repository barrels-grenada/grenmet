import { describe, expect, it, vi } from "vitest";

const exchange = vi.fn();

vi.mock("server-only", () => ({}));
vi.mock("@barrelsgd/auth/server", () => ({
  clearSessionCookie: vi.fn(),
  exchangeSessionForAccessToken: exchange,
  readSessionCookie: async () => "token",
}));
vi.mock("@/lib/auth-config", () => ({ authConfig: {} }));

async function recordedUnder13(answer: Record<string, unknown>) {
  exchange.mockResolvedValue({
    access_token: "access",
    user: { email: "a@b.c", full_name: "A", id: "account-1" },
    ...answer,
  });
  const { getSession } = await import("./session");
  return (await getSession())?.recordedUnder13;
}

describe("recordedUnder13", () => {
  it.each([
    ["false", { recorded_under_13: false }, false],
    ["true", { recorded_under_13: true }, true],
    ["null", { recorded_under_13: null }, true],
    ["missing", {}, true],
  ])("reads an answer of %s", async (_name, answer, expected) => {
    expect(await recordedUnder13(answer)).toBe(expected);
  });
});
