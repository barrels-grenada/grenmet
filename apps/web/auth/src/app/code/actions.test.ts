import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const authApiFetch = vi.hoisted(() => vi.fn());
const writeSessionCookie = vi.hoisted(() => vi.fn());
vi.mock("@barrelsgd/auth/server", () => ({ authApiFetch }));
vi.mock("@/lib/auth-config", () => ({ getAuthConfig: () => ({}) }));
const reportError = vi.hoisted(() => vi.fn());
vi.mock("@/lib/report-error", () => ({ reportError }));
// The cookie that ties the code email's Continue link to this browser (#3976).
const startCodeBrowser = vi.hoisted(() => vi.fn());
const clearCodeBrowser = vi.hoisted(() => vi.fn());
vi.mock("@/lib/code-link-cookies", () => ({
  clearCodeBrowser,
  startCodeBrowser,
}));
const NONCE = "n".repeat(43);
// The versions come from the API at the moment of the click, never from this build.
const API_VERSIONS = {
  privacy_version: "2031-02-03",
  terms_version: "2031-01-02",
};
const currentTermsVersions = vi.hoisted(() => vi.fn());
vi.mock("@/lib/terms-versions", () => ({ currentTermsVersions }));
// The one-time passkey prompt has its own tests (lib/passkey-offer.test.ts).
const passkeyUpgradeDestination = vi.hoisted(() => vi.fn());
vi.mock("@/lib/passkey-offer", () => ({ passkeyUpgradeDestination }));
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
import { initialEmailCodeState } from "@/app/actions-types";
import { emailCodeAction } from "./actions";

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
beforeEach(() => {
  currentTermsVersions.mockResolvedValue(API_VERSIONS);
  startCodeBrowser.mockResolvedValue(NONCE);
});

describe("emailCodeAction", () => {
  it("sends a code, then signs in and returns to where sign-in started", async () => {
    authApiFetch.mockResolvedValueOnce({ message: "sent" });
    const sent = await emailCodeAction(
      initialEmailCodeState,
      form({ email: "Kezia@Example.com" })
    );
    expect(sent).toEqual({
      email: "kezia@example.com",
      error: null,
      resendAfterSeconds: 60,
      step: "code",
    });

    authApiFetch.mockResolvedValueOnce({
      session_token: "account-session",
      user: { id: "ann" },
      session_expires_at: "2030-01-01T00:00:00Z",
    });
    const result = await outcome(
      emailCodeAction(
        sent,
        form({
          email: "kezia@example.com",
          code: "123456",
          returnTo: "/continue?app=events&state=s",
        })
      )
    );
    expect(result).toBe("redirect:/continue?app=events&state=s&account=ann");
    expect(writeSessionCookie).toHaveBeenCalledWith(
      "account-session",
      "2030-01-01T00:00:00Z"
    );
  });

  it("answers a code request the same way for every address", async () => {
    // The API's reply never says whether an account exists; nor does this one.
    authApiFetch.mockResolvedValue({ message: "sent" });
    const known = await emailCodeAction(
      initialEmailCodeState,
      form({ email: "known@example.com" })
    );
    const unknown = await emailCodeAction(
      initialEmailCodeState,
      form({ email: "new@example.com" })
    );
    expect({ ...known, email: "" }).toEqual({ ...unknown, email: "" });
  });

  it("asks for the authenticator code when two-factor is on", async () => {
    authApiFetch.mockRejectedValueOnce(
      new AuthApiError(
        400,
        "Two-factor authentication code required or invalid"
      )
    );
    const result = await emailCodeAction(
      { email: "k@example.com", error: null, step: "code" },
      form({ email: "k@example.com", code: "123456" })
    );
    expect(result).toEqual({
      email: "k@example.com",
      error: null,
      step: "mfa",
    });
  });

  it("shows the API's reason for a wrong code", async () => {
    authApiFetch.mockRejectedValueOnce(
      new AuthApiError(400, "That code is wrong or has expired.")
    );
    const result = await emailCodeAction(
      { email: "k@example.com", error: null, step: "code" },
      form({ email: "k@example.com", code: "000000" })
    );
    expect(result.error).toBe("That code is wrong or has expired.");
    expect(writeSessionCookie).not.toHaveBeenCalled();
  });

  it("passes the Turnstile token with the code request", async () => {
    authApiFetch.mockResolvedValueOnce({ message: "sent" });
    await emailCodeAction(
      initialEmailCodeState,
      form({ email: "k@example.com", turnstile_token: "tok-1" })
    );
    expect(authApiFetch).toHaveBeenCalledWith(
      {},
      "/auth/email-code/start",
      expect.anything(),
      {
        body: {
          email: "k@example.com",
          ...API_VERSIONS,
          browser_nonce: NONCE,
          turnstile_token: "tok-1",
        },
        method: "POST",
      }
    );
  });

  it("sends no token field when the page has no widget", async () => {
    authApiFetch.mockResolvedValueOnce({ message: "sent" });
    await emailCodeAction(
      initialEmailCodeState,
      form({ email: "k@example.com" })
    );
    // The button is the agreement: the versions this page showed go with the request.
    expect(authApiFetch.mock.calls[0]?.[3]).toEqual({
      body: {
        email: "k@example.com",
        ...API_VERSIONS,
        browser_nonce: NONCE,
      },
      method: "POST",
    });
  });

  it("shows the check, with no error, when the API asks for it on a first request", async () => {
    authApiFetch.mockRejectedValueOnce(
      new AuthApiError(400, "Verification failed")
    );
    const result = await emailCodeAction(
      initialEmailCodeState,
      form({ email: "k@example.com" })
    );
    expect(result).toEqual({
      email: "k@example.com",
      error: null,
      needsCheck: true,
      step: "email",
    });
  });

  it("asks for the check again when the API refuses the token", async () => {
    authApiFetch.mockRejectedValueOnce(
      new AuthApiError(400, "Verification failed")
    );
    const result = await emailCodeAction(
      initialEmailCodeState,
      form({ email: "k@example.com", turnstile_token: "stale" })
    );
    expect(result).toEqual({
      email: "k@example.com",
      error: "We couldn't confirm this request came from a person. Try again.",
      needsCheck: true,
      step: "email",
    });
  });

  it("keeps the check on after a request it passed", async () => {
    authApiFetch.mockResolvedValueOnce({ message: "sent" });
    const result = await emailCodeAction(
      { ...initialEmailCodeState, needsCheck: true },
      form({ email: "k@example.com", turnstile_token: "tok-2" })
    );
    expect(result.needsCheck).toBe(true);
    expect(result.step).toBe("code");
  });
});

describe("emailCodeAction and the one-time passkey prompt", () => {
  it("goes to the prompt when the offer is made, with returnTo kept", async () => {
    authApiFetch.mockResolvedValueOnce({
      access_token: "access",
      session_token: "account-session",
      user: { id: "ann" },
      session_expires_at: "2030-01-01T00:00:00Z",
    });
    passkeyUpgradeDestination.mockResolvedValueOnce(
      "/passkeys/new?returnTo=%2Fcontinue"
    );
    const result = await outcome(
      emailCodeAction(
        { email: "kezia@example.com", error: null, step: "code" },
        form({
          email: "kezia@example.com",
          code: "123456",
          returnTo: "/continue?app=events",
        })
      )
    );
    expect(passkeyUpgradeDestination).toHaveBeenCalledWith(
      "access",
      "/continue?app=events&account=ann"
    );
    expect(result).toBe("redirect:/passkeys/new?returnTo=%2Fcontinue");
  });

  it("still sends the code, with no versions, when the API cannot give them", async () => {
    currentTermsVersions.mockResolvedValue({});
    authApiFetch.mockResolvedValueOnce({ message: "sent" });
    const sent = await emailCodeAction(
      initialEmailCodeState,
      form({ email: "kezia@example.com" })
    );
    expect(sent.step).toBe("code");
    expect(authApiFetch.mock.calls[0]?.[3]).toEqual({
      body: { browser_nonce: NONCE, email: "kezia@example.com" },
      method: "POST",
    });
  });
});

describe("emailCodeAction newsletter and the Continue link", () => {
  it("asks for the newsletter only when the box is ticked, and remembers it for a resend", async () => {
    authApiFetch.mockResolvedValueOnce({ message: "sent" });
    const sent = await emailCodeAction(
      initialEmailCodeState,
      form({ email: "k@example.com", newsletter: "on", returnTo: "/apps" })
    );
    expect(authApiFetch.mock.calls[0]?.[3].body).toEqual({
      browser_nonce: NONCE,
      email: "k@example.com",
      newsletter_opt_in: true,
      ...API_VERSIONS,
    });
    expect(startCodeBrowser).toHaveBeenCalledWith("/apps");
    expect(sent.newsletter).toBe(true);
  });

  it("sends no newsletter field when the box is unticked", async () => {
    authApiFetch.mockResolvedValueOnce({ message: "sent" });
    const sent = await emailCodeAction(
      initialEmailCodeState,
      form({ email: "k@example.com" })
    );
    expect(authApiFetch.mock.calls[0]?.[3].body).not.toHaveProperty(
      "newsletter_opt_in"
    );
    expect(sent.newsletter).toBeUndefined();
  });

  it("clears the browser cookie when the code signs in", async () => {
    authApiFetch.mockResolvedValueOnce({
      access_token: "a",
      session_expires_at: "2031-01-01T00:00:00Z",
      session_token: "s",
      user: { id: "ann" },
    });
    await outcome(
      emailCodeAction(
        { email: "k@example.com", error: null, step: "code" },
        form({ email: "k@example.com", code: "123456" })
      )
    );
    expect(clearCodeBrowser).toHaveBeenCalled();
  });
});
