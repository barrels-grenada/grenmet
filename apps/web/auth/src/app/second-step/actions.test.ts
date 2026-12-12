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
      return { access_token };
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
    const result = await secondStepOptionsAction();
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
    expect(await secondStepOptionsAction()).toEqual({
      ok: false,
      reason: "sign-in",
    });
    expect(api.authApiFetch).not.toHaveBeenCalled();
  });

  it("says unavailable on a 403 and locked on a 429", async () => {
    api.authApiFetch.mockRejectedValueOnce(new AuthApiError(403, "x"));
    expect(await secondStepOptionsAction()).toEqual({
      ok: false,
      reason: "unavailable",
    });
    api.authApiFetch.mockRejectedValueOnce(new AuthApiError(429, "x"));
    expect(await secondStepOptionsAction()).toEqual({
      ok: false,
      reason: "locked",
    });
  });
});

describe("secondStepVerifyAction", () => {
  it("sends the cookie's token with the credential and deletes the cookie", async () => {
    jar.get.mockReturnValue({ value: "ceremony-token" });
    api.authApiFetch.mockResolvedValue({ method: "passkey" });
    expect(await secondStepVerifyAction({ id: "cred" })).toEqual({ ok: true });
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
    expect(await secondStepVerifyAction({ id: "cred" })).toEqual({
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
    expect(await secondStepVerifyAction({ id: "cred" })).toEqual({
      ok: false,
      reason: "failed",
    });
    expect(api.authApiFetch).not.toHaveBeenCalled();
  });

  it("treats 409 (already passed) as done", async () => {
    jar.get.mockReturnValue({ value: "t" });
    api.authApiFetch.mockRejectedValue(new AuthApiError(409, "done"));
    expect(await secondStepVerifyAction({ id: "c" })).toEqual({ ok: true });
  });
});

describe("secondStepRecoveryAction", () => {
  it("sends the code without spaces and dashes", async () => {
    api.authApiFetch.mockResolvedValue({ method: "totp" });
    expect(await secondStepRecoveryAction("ABCD-EF12 3456")).toEqual({
      ok: true,
    });
    expect(sentBody()).toEqual({
      code: "ABCDEF123456",
    });
  });

  it("refuses a too-short code without calling the API", async () => {
    expect(await secondStepRecoveryAction("abc")).toEqual({
      ok: false,
      reason: "failed",
    });
    expect(api.authApiFetch).not.toHaveBeenCalled();
  });

  it("answers a wrong code with failed, and a lock with locked", async () => {
    api.authApiFetch.mockRejectedValueOnce(new AuthApiError(400, "no"));
    expect(await secondStepRecoveryAction("ABCDEF123456")).toEqual({
      ok: false,
      reason: "failed",
    });
    api.authApiFetch.mockRejectedValueOnce(new AuthApiError(429, "locked"));
    expect(await secondStepRecoveryAction("ABCDEF123456")).toEqual({
      ok: false,
      reason: "locked",
    });
  });
});
