import { AuthApiError } from "@barrelsgd/auth";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

// A cookie jar in memory: the ceremony token is written, read once and cleared.
const jar = vi.hoisted(() => new Map<string, string>());
vi.mock("@/lib/passkey-cookies", () => ({
  PASSKEY_SIGN_IN_COOKIE: "__Host-passkey_sign_in",
  PASSKEY_REGISTER_COOKIE: "__Host-passkey_register",
  setCeremonyToken: vi.fn((name: string, token: string) => {
    jar.set(name, token);
    return Promise.resolve();
  }),
  takeCeremonyToken: vi.fn((name: string) => {
    const token = jar.get(name) ?? null;
    jar.delete(name);
    return Promise.resolve(token);
  }),
  rememberPasskeyOffer: vi.fn(() => Promise.resolve()),
}));

const api = vi.hoisted(() => ({
  passkeySignInOptions: vi.fn(),
  passkeySignInVerify: vi.fn(),
  passkeyRegisterOptions: vi.fn(),
  passkeyRegisterVerify: vi.fn(),
}));
vi.mock("@/lib/passkey-api", () => api);

const session = vi.hoisted(() => ({
  readSessionCookie: vi.fn(),
  exchangeSessionForAccessToken: vi.fn(),
  writeSessionCookie: vi.fn(() => Promise.resolve()),
}));
vi.mock("@/lib/session", () => ({
  ...session,
  isAuthApiError: (error: unknown) => error instanceof AuthApiError,
}));

const reportError = vi.hoisted(() => vi.fn());
vi.mock("@/lib/report-error", () => ({ reportError }));

vi.mock("@/lib/return-to", () => ({
  getSafeReturnTo: (value: string | null | undefined) =>
    value?.startsWith("/") ? value : null,
}));

vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`redirect:${url}`);
  },
}));

import type { PasskeyAssertion, PasskeyAttestation } from "@/lib/passkey-types";
import {
  PASSKEY_ADD_FAILED,
  PASSKEY_CODE_NEEDED,
  PASSKEY_SIGN_IN_AGAIN,
  PASSKEY_SIGN_IN_FAILED,
  PASSKEY_UNAVAILABLE,
} from "@/lib/passkey-types";
import {
  beginPasskeyRegistration,
  beginPasskeySignIn,
  dismissPasskeyPrompt,
  finishPasskeyRegistration,
  finishPasskeySignIn,
} from "./actions";

const CREDENTIAL = {
  id: "abc",
  rawId: "abc",
  response: {},
  type: "public-key",
} as unknown as PasskeyAssertion;
const ATTESTATION = {
  id: "abc",
  rawId: "abc",
  response: {},
  type: "public-key",
} as unknown as PasskeyAttestation;
const OPTIONS = { options: { challenge: "c" }, ceremony_token: "token-1" };

/** A page that keeps its form while someone is signed in (/code, a second sign-in). */
function page(returnTo: string | null) {
  return { askWhenSignedIn: false, returnTo };
}

async function outcome(promise: Promise<unknown>) {
  try {
    return await promise;
  } catch (error) {
    return (error as Error).message;
  }
}

beforeEach(() => {
  jar.clear();
  vi.clearAllMocks();
  session.readSessionCookie.mockResolvedValue("session-token");
  session.exchangeSessionForAccessToken.mockResolvedValue({
    access_token: "access",
    user: { email: "ann@example.com", full_name: "Ann", id: "ann" },
  });
});

describe("beginPasskeySignIn", () => {
  it("keeps the ceremony token in the cookie and returns only the options", async () => {
    api.passkeySignInOptions.mockResolvedValue(OPTIONS);
    const result = await beginPasskeySignIn(page(null));
    expect(result).toEqual({ ok: true, options: OPTIONS.options });
    expect(JSON.stringify(result)).not.toContain("token-1");
    expect(jar.get("__Host-passkey_sign_in")).toBe("token-1");
  });

  it("reports unavailable when the flag is off (404), without reporting it", async () => {
    api.passkeySignInOptions.mockRejectedValue(new AuthApiError(404, "Nope"));
    expect(await beginPasskeySignIn(page(null))).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("reports a server fault as failed, and reports it", async () => {
    api.passkeySignInOptions.mockRejectedValue(new AuthApiError(500, "Boom"));
    expect(await beginPasskeySignIn(page(null))).toEqual({
      ok: false,
      reason: "failed",
    });
    expect(reportError).toHaveBeenCalledTimes(1);
  });
});

describe("finishPasskeySignIn", () => {
  it("refuses without a ceremony cookie, and never calls the API", async () => {
    expect(await finishPasskeySignIn(CREDENTIAL, page("/"))).toEqual({
      ok: false,
      error: PASSKEY_SIGN_IN_FAILED,
    });
    expect(api.passkeySignInVerify).not.toHaveBeenCalled();
  });

  it("opens the session, clears the ceremony, and goes to returnTo", async () => {
    jar.set("__Host-passkey_sign_in", "token-1");
    api.passkeySignInVerify.mockResolvedValue({
      session_token: "account-session",
      user: { id: "ann" },
      session_expires_at: "2030-01-01T00:00:00Z",
    });
    const result = await outcome(
      finishPasskeySignIn(CREDENTIAL, page("/continue?app=events"))
    );
    expect(api.passkeySignInVerify).toHaveBeenCalledWith(
      "token-1",
      CREDENTIAL,
      undefined
    );
    expect(session.writeSessionCookie).toHaveBeenCalledWith(
      "account-session",
      "2030-01-01T00:00:00Z"
    );
    expect(result).toBe("redirect:/continue?app=events&account=ann");
    expect(jar.has("__Host-passkey_sign_in")).toBe(false);
  });

  it("uses the same plain message for a refused passkey, and does not report it", async () => {
    jar.set("__Host-passkey_sign_in", "token-1");
    api.passkeySignInVerify.mockRejectedValue(new AuthApiError(400, "Refused"));
    expect(await finishPasskeySignIn(CREDENTIAL, page(null))).toEqual({
      ok: false,
      error: PASSKEY_SIGN_IN_FAILED,
    });
    expect(session.writeSessionCookie).not.toHaveBeenCalled();
    expect(reportError).not.toHaveBeenCalled();
    expect(jar.has("__Host-passkey_sign_in")).toBe(false);
  });

  it("sends the authenticator code, and asks for it when the account needs one", async () => {
    jar.set("__Host-passkey_sign_in", "token-1");
    api.passkeySignInVerify.mockRejectedValue(
      new AuthApiError(400, "Code required", [], "totp_code_required")
    );
    expect(await finishPasskeySignIn(CREDENTIAL, page(null))).toEqual({
      ok: false,
      error: PASSKEY_CODE_NEEDED,
      needsCode: true,
    });
    expect(reportError).not.toHaveBeenCalled();
    // The ceremony is spent: the cookie is gone, so the retry needs a new one.
    expect(jar.has("__Host-passkey_sign_in")).toBe(false);

    jar.set("__Host-passkey_sign_in", "token-2");
    api.passkeySignInVerify.mockResolvedValue({
      session_token: "account-session",
      user: { id: "ann" },
      session_expires_at: "2030-01-01T00:00:00Z",
    });
    await outcome(
      finishPasskeySignIn(CREDENTIAL, {
        ...page("/"),
        totpCode: " 123456 ",
      })
    );
    expect(api.passkeySignInVerify).toHaveBeenLastCalledWith(
      "token-2",
      CREDENTIAL,
      "123456"
    );
  });

  it("reports a server fault and still falls back to the email code", async () => {
    jar.set("__Host-passkey_sign_in", "token-1");
    api.passkeySignInVerify.mockRejectedValue(new AuthApiError(503, "Down"));
    expect(await finishPasskeySignIn(CREDENTIAL, page(null))).toEqual({
      ok: false,
      error: PASSKEY_SIGN_IN_FAILED,
    });
    expect(reportError).toHaveBeenCalledTimes(1);
  });

  it("refuses a credential that is not an object", async () => {
    jar.set("__Host-passkey_sign_in", "token-1");
    const result = await finishPasskeySignIn(
      "nope" as unknown as typeof CREDENTIAL,
      page("/")
    );
    expect(result.ok).toBe(false);
    expect(api.passkeySignInVerify).not.toHaveBeenCalled();
  });
});

describe("passkey registration", () => {
  it("needs a signed-in session to begin", async () => {
    session.readSessionCookie.mockResolvedValue(null);
    expect(await beginPasskeyRegistration("ann")).toEqual({
      ok: false,
      reason: "failed",
    });
    expect(api.passkeyRegisterOptions).not.toHaveBeenCalled();
  });

  it("begins with the access token and keeps the ceremony in the cookie", async () => {
    api.passkeyRegisterOptions.mockResolvedValue(OPTIONS);
    const result = await beginPasskeyRegistration("ann");
    expect(api.passkeyRegisterOptions).toHaveBeenCalledWith("access");
    expect(result).toEqual({ ok: true, options: OPTIONS.options });
    expect(jar.get("__Host-passkey_register")).toBe("token-1");
  });

  it("returns recovery codes once, when the API sends them", async () => {
    jar.set("__Host-passkey_register", "token-1");
    api.passkeyRegisterVerify.mockResolvedValue({
      passkey: { id: "p1" },
      recovery_codes: ["AAAA-1111", "BBBB-2222"],
    });
    expect(await finishPasskeyRegistration(ATTESTATION, "ann")).toEqual({
      ok: true,
      recoveryCodes: ["AAAA-1111", "BBBB-2222"],
    });
    expect(api.passkeyRegisterVerify).toHaveBeenCalledWith(
      "access",
      "token-1",
      ATTESTATION
    );
  });

  it("asks for a fresh sign-in when the API refuses the proof (403)", async () => {
    jar.set("__Host-passkey_register", "token-1");
    api.passkeyRegisterVerify.mockRejectedValue(new AuthApiError(403, "Fresh"));
    expect(await finishPasskeyRegistration(ATTESTATION, "ann")).toEqual({
      ok: false,
      error: PASSKEY_SIGN_IN_AGAIN,
    });
  });

  it("says passkeys are unavailable when the flag is off", async () => {
    jar.set("__Host-passkey_register", "token-1");
    api.passkeyRegisterVerify.mockRejectedValue(new AuthApiError(404, "Nope"));
    expect(await finishPasskeyRegistration(ATTESTATION, "ann")).toEqual({
      ok: false,
      error: PASSKEY_UNAVAILABLE,
    });
  });

  it("uses the generic add message for any other refusal", async () => {
    jar.set("__Host-passkey_register", "token-1");
    api.passkeyRegisterVerify.mockRejectedValue(new AuthApiError(400, "Bad"));
    expect(await finishPasskeyRegistration(ATTESTATION, "ann")).toEqual({
      ok: false,
      error: PASSKEY_ADD_FAILED,
    });
  });
});

describe("a passkey prompt drawn for another account", () => {
  it.each(["ben", ""])("adds nothing at the start (%j)", async (account) => {
    expect(await beginPasskeyRegistration(account)).toEqual({
      ok: false,
      reason: "other-account",
    });
    expect(api.passkeyRegisterOptions).not.toHaveBeenCalled();
    expect(jar.size).toBe(0);
  });

  it.each(["token-1", null])(
    "adds nothing at the end, and changes no cookie (%j)",
    async (token) => {
      if (token) jar.set("__Host-passkey_register", token);
      expect(await finishPasskeyRegistration(ATTESTATION, "ben")).toEqual({
        ok: false,
        error: PASSKEY_ADD_FAILED,
        otherAccount: true,
      });
      expect(api.passkeyRegisterVerify).not.toHaveBeenCalled();
      expect(jar.size).toBe(token ? 1 : 0);
    }
  );

  it("asks on Not now when the auth service can't say who is signed in", async () => {
    session.exchangeSessionForAccessToken.mockRejectedValue(
      new AuthApiError(503, "Down")
    );
    const data = new FormData();
    data.set("account", "ann");
    await expect(dismissPasskeyPrompt(data)).rejects.toThrow(
      "redirect:/?ask=1"
    );
  });

  it("asks who is signing in on Not now", async () => {
    const data = new FormData();
    data.set("account", "ben");
    data.set("returnTo", "/continue?app=events");
    await expect(dismissPasskeyPrompt(data)).rejects.toThrow(
      `redirect:/?ask=1&returnTo=${encodeURIComponent("/continue?app=events")}`
    );
  });
});

describe("dismissPasskeyPrompt", () => {
  it("remembers the dismissal and goes to a safe returnTo", async () => {
    const data = new FormData();
    data.set("account", "ann");
    data.set("returnTo", "/continue?app=events");
    await expect(dismissPasskeyPrompt(data)).rejects.toThrow(
      "redirect:/continue?app=events"
    );
  });

  it("falls back to the account home for an unsafe returnTo", async () => {
    const data = new FormData();
    data.set("account", "ann");
    data.set("returnTo", "https://evil.example");
    await expect(dismissPasskeyPrompt(data)).rejects.toThrow("redirect:/");
  });
});
