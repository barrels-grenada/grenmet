import { beforeEach, describe, expect, it, vi } from "vitest";

const jar = vi.hoisted(() => ({
  delete: vi.fn(),
  get: vi.fn((_name?: string): { value: string } | undefined => undefined),
}));
vi.mock("next/headers", () => ({ cookies: () => Promise.resolve(jar) }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));
vi.mock("@/lib/modern-auth", () => ({
  googleFinish: vi.fn().mockResolvedValue({
    access_token: "access-token",
    session_expires_at: "2030-01-01T00:00:00Z",
    session_token: "session-token",
  }),
}));
vi.mock("@/lib/session", () => ({
  isAuthApiError: () => false,
  writeSessionCookie: vi.fn(),
}));
vi.mock("@/lib/return-to", () => ({
  getSafeReturnTo: (value: string | undefined) =>
    value === "/continue?app=docs" ? value : null,
}));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
const passkeyUpgradeDestination = vi.hoisted(() => vi.fn());
vi.mock("@/lib/passkey-offer", () => ({ passkeyUpgradeDestination }));

import { completeGoogle } from "./actions";

function form() {
  const data = new FormData();
  data.set("totp_code", "123456");
  return data;
}

async function outcome() {
  try {
    return await completeGoogle("", form());
  } catch (error) {
    return (error as Error).message;
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  passkeyUpgradeDestination.mockResolvedValue(null);
  const values: Record<string, string> = {
    google_challenge: "challenge",
    google_return: "/continue?app=docs",
  };
  jar.get.mockImplementation((name?: string) =>
    name && values[name] ? { value: values[name] } : undefined
  );
});

describe("completeGoogle (the code step after Google)", () => {
  it("offers the passkey prompt, keeping the return address", async () => {
    passkeyUpgradeDestination.mockResolvedValueOnce("/passkeys/new?x=1");
    expect(await outcome()).toBe("redirect:/passkeys/new?x=1");
    expect(passkeyUpgradeDestination).toHaveBeenCalledWith(
      "access-token",
      "/continue?app=docs"
    );
  });

  it("goes straight to the return address when no offer is due", async () => {
    expect(await outcome()).toBe("redirect:/continue?app=docs");
  });
});
