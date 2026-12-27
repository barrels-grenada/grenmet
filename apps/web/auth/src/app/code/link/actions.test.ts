import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const authApiFetch = vi.hoisted(() => vi.fn());
const writeSessionCookie = vi.hoisted(() => vi.fn());
vi.mock("@barrelsgd/auth/server", () => ({ authApiFetch }));
vi.mock("@/lib/auth-config", () => ({ getAuthConfig: () => ({}) }));
const reportError = vi.hoisted(() => vi.fn());
vi.mock("@/lib/report-error", () => ({ reportError }));
const readCodeBrowser = vi.hoisted(() => vi.fn());
const clearCodeBrowser = vi.hoisted(() => vi.fn());
vi.mock("@/lib/code-link-cookies", () => ({
  clearCodeBrowser,
  readCodeBrowser,
}));
vi.mock("@/lib/passkey-offer", () => ({
  passkeyUpgradeDestination: vi.fn(async () => null),
}));
vi.mock("@/lib/return-to", () => ({
  getSafeReturnTo: (value: string | null) =>
    value?.startsWith("/") ? value : null,
}));
vi.mock("@/lib/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/session")>()),
  writeSessionCookie,
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`redirect:${url}`);
  },
}));

import { AuthApiError } from "@barrelsgd/auth";
import { linkSignInAction } from "./actions";

const NONCE = "n".repeat(43);

function form(fields: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

async function outcome(promise: Promise<unknown>) {
  try {
    return await promise;
  } catch (error) {
    return (error as Error).message;
  }
}

afterEach(() => vi.resetAllMocks());

describe("linkSignInAction", () => {
  it("signs in with the cookie value and returns to where sign-in started", async () => {
    readCodeBrowser.mockResolvedValue({
      nonce: NONCE,
      returnTo: "/continue?app=x",
    });
    authApiFetch.mockResolvedValueOnce({
      access_token: "a",
      session_expires_at: "2031-01-01T00:00:00Z",
      session_token: "s",
      user: { id: "ann" },
    });
    expect(await outcome(linkSignInAction(form({ token: "t" })))).toBe(
      "redirect:/continue?app=x&account=ann"
    );
    expect(authApiFetch.mock.calls[0]?.[1]).toBe("/auth/email-code/link");
    expect(authApiFetch.mock.calls[0]?.[3].body).toEqual({
      browser_nonce: NONCE,
      token: "t",
      totp_code: null,
    });
    expect(writeSessionCookie).toHaveBeenCalledWith(
      "s",
      "2031-01-01T00:00:00Z"
    );
    expect(clearCodeBrowser).toHaveBeenCalled();
  });

  it("sends no nonce from a device that never asked for the code", async () => {
    readCodeBrowser.mockResolvedValue({ nonce: null, returnTo: null });
    authApiFetch.mockRejectedValueOnce(
      new AuthApiError(403, "other_device: open this link on the device")
    );
    expect(await outcome(linkSignInAction(form({ token: "t" })))).toBe(
      "redirect:/code/link?error=other_device&token=t"
    );
    expect(writeSessionCookie).not.toHaveBeenCalled();
  });

  it("asks for the authenticator code when the account has two-step on", async () => {
    readCodeBrowser.mockResolvedValue({ nonce: NONCE, returnTo: null });
    authApiFetch.mockRejectedValueOnce(
      new AuthApiError(
        400,
        "Two-factor authentication code required or invalid"
      )
    );
    expect(await outcome(linkSignInAction(form({ token: "t" })))).toBe(
      "redirect:/code/link?error=mfa&token=t"
    );
  });

  it("says a used or expired link is invalid, and reports a server failure", async () => {
    readCodeBrowser.mockResolvedValue({ nonce: NONCE, returnTo: null });
    authApiFetch.mockRejectedValueOnce(new AuthApiError(400, "expired"));
    expect(await outcome(linkSignInAction(form({ token: "t" })))).toBe(
      "redirect:/code/link?error=invalid&token=t"
    );
    expect(reportError).not.toHaveBeenCalled();
    authApiFetch.mockRejectedValueOnce(new Error("down"));
    expect(await outcome(linkSignInAction(form({ token: "t" })))).toBe(
      "redirect:/code/link?error=failed&token=t"
    );
    expect(reportError).toHaveBeenCalledTimes(1);
  });

  it("sends a missing token to the invalid page without calling the API", async () => {
    readCodeBrowser.mockResolvedValue({ nonce: null, returnTo: null });
    expect(await outcome(linkSignInAction(form({})))).toBe(
      "redirect:/code/link?error=invalid"
    );
    expect(authApiFetch).not.toHaveBeenCalled();
  });
});
