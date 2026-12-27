import { AuthApiError } from "@barrelsgd/auth";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ authApiFetch: vi.fn() }));
const jar = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), delete: vi.fn() }));
const account = vi.hoisted(() => ({ token: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@barrelsgd/auth/server", () => api);
vi.mock("next/headers", () => ({ cookies: () => Promise.resolve(jar) }));
vi.mock("@/lib/auth-config", () => ({ getAuthConfig: () => ({}) }));
vi.mock("@/lib/env", () => ({ env: { NODE_ENV: "production" } }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("@/lib/session", () => ({
  isAuthApiError: (error: unknown) => error instanceof AuthApiError,
  readSessionCookie: () => Promise.resolve("sess"),
  exchangeSessionForAccessToken: () =>
    account.token().then((access_token: string | null) => {
      if (!access_token) throw new AuthApiError(401, "no");
      return {
        access_token,
        user: { email: "ann@example.com", full_name: "Ann", id: "ann" },
      };
    }),
}));

const {
  secondStepOptionsAction,
  secondStepRecoveryAction,
  secondStepVerifyAction,
} = await import("./actions");

function sentBody(): unknown {
  const options = api.authApiFetch.mock.calls[0]?.[3] as
    | { body?: unknown }
    | undefined;
  return options?.body;
}

const COOKIE = "__Host-second_step_ceremony";

beforeEach(() => {
  vi.clearAllMocks();
  account.token.mockResolvedValue("tok");
});

describe("secondStepOptionsAction", () => {
  it("keeps the ceremony token in a server-only __Host- cookie, not in the answer", async () => {
    api.authApiFetch.mockResolvedValue({
      options: { challenge: "c" },
      ceremony_token: "t".repeat(40),
    });
    const result = await secondStepOptionsAction("ann");
    expect(result).toEqual({ ok: true, options: { challenge: "c" } });
    expect(JSON.stringify(result)).not.toContain("ttttt");
    expect(jar.set).toHaveBeenCalledWith(
      COOKIE,
      "t".repeat(40),
      expect.objectContaining({ httpOnly: true, secure: true, path: "/" })
    );
  });

  it("asks to sign in without an account session", async () => {
    account.token.mockResolvedValue(null);
    expect(await secondStepOptionsAction("ann")).toEqual({
      ok: false,
      reason: "sign-in",
    });
    expect(api.authApiFetch).not.toHaveBeenCalled();
  });

  it("says unavailable on a 403 and locked on a 429", async () => {
    api.authApiFetch.mockRejectedValueOnce(new AuthApiError(403, "x"));
    expect(await secondStepOptionsAction("ann")).toEqual({
      ok: false,
      reason: "unavailable",
    });
    api.authApiFetch.mockRejectedValueOnce(new AuthApiError(429, "x"));
    expect(await secondStepOptionsAction("ann")).toEqual({
      ok: false,
      reason: "locked",
    });
  });
});

describe("secondStepOptionsAction after another tab passed the step", () => {
  it("says it is done on a 409, and starts no ceremony", async () => {
    api.authApiFetch.mockRejectedValue(new AuthApiError(409, "done"));
    expect(await secondStepOptionsAction("ann")).toEqual({
      ok: true,
      alreadyDone: true,
    });
    expect(jar.set).not.toHaveBeenCalled();
  });
});

describe("secondStepVerifyAction", () => {
  it("sends the cookie's token with the credential and deletes the cookie", async () => {
    jar.get.mockReturnValue({ value: "ceremony-token" });
    api.authApiFetch.mockResolvedValue({ method: "passkey" });
    expect(await secondStepVerifyAction({ id: "cred" }, "ann")).toEqual({
      ok: true,
    });
    expect(jar.delete).toHaveBeenCalledWith({
      name: COOKIE,
      path: "/",
      secure: true,
    });
    expect(sentBody()).toEqual({
      ceremony_token: "ceremony-token",
      credential: { id: "cred" },
    });
  });

  it("deletes the cookie even when the API refuses, so a token is used once", async () => {
    jar.get.mockReturnValue({ value: "ceremony-token" });
    api.authApiFetch.mockRejectedValue(new AuthApiError(400, "no"));
    expect(await secondStepVerifyAction({ id: "cred" }, "ann")).toEqual({
      ok: false,
      reason: "failed",
    });
    expect(jar.delete).toHaveBeenCalledWith({
      name: COOKIE,
      path: "/",
      secure: true,
    });
  });

  it("refuses without the cookie and never calls the API", async () => {
    jar.get.mockReturnValue(undefined);
    expect(await secondStepVerifyAction({ id: "cred" }, "ann")).toEqual({
      ok: false,
      reason: "failed",
    });
    expect(api.authApiFetch).not.toHaveBeenCalled();
  });

  it("treats 409 (already passed) as done", async () => {
    jar.get.mockReturnValue({ value: "t" });
    api.authApiFetch.mockRejectedValue(new AuthApiError(409, "done"));
    expect(await secondStepVerifyAction({ id: "c" }, "ann")).toEqual({
      ok: true,
    });
  });
});

describe("secondStepRecoveryAction", () => {
  it("sends the code without spaces and dashes", async () => {
    api.authApiFetch.mockResolvedValue({ method: "totp" });
    expect(await secondStepRecoveryAction("ABCD-EF12 3456", "ann")).toEqual({
      ok: true,
    });
    expect(sentBody()).toEqual({
      code: "ABCDEF123456",
    });
  });

  it("refuses a too-short code without calling the API", async () => {
    expect(await secondStepRecoveryAction("abc", "ann")).toEqual({
      ok: false,
      reason: "failed",
    });
    expect(api.authApiFetch).not.toHaveBeenCalled();
  });

  it("answers a wrong code with failed, and a lock with locked", async () => {
    api.authApiFetch.mockRejectedValueOnce(new AuthApiError(400, "no"));
    expect(await secondStepRecoveryAction("ABCDEF123456", "ann")).toEqual({
      ok: false,
      reason: "failed",
    });
    api.authApiFetch.mockRejectedValueOnce(new AuthApiError(429, "locked"));
    expect(await secondStepRecoveryAction("ABCDEF123456", "ann")).toEqual({
      ok: false,
      reason: "locked",
    });
  });
});

describe("a second step drawn for another account", () => {
  const OTHER = { ok: false, reason: "other-account" };

  it.each(["ben", ""])("asks nothing of the API (%j)", async (drawnFor) => {
    // Even an account that has already passed (409) is not taken as done.
    api.authApiFetch.mockRejectedValue(new AuthApiError(409, "done"));
    jar.get.mockReturnValue({ value: "ceremony-token" });
    expect(await secondStepOptionsAction(drawnFor)).toEqual(OTHER);
    expect(await secondStepVerifyAction({ id: "cred" }, drawnFor)).toEqual(
      OTHER
    );
    expect(await secondStepRecoveryAction("ABCDEF123456", drawnFor)).toEqual(
      OTHER
    );
    expect(api.authApiFetch).not.toHaveBeenCalled();
    // It may be the ceremony of the account that is signed in now.
    expect(jar.delete).not.toHaveBeenCalled();
  });
});
