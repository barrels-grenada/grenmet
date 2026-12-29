import { AuthApiError } from "@barrelsgd/auth";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ authApiFetch: vi.fn() }));
const jar = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), delete: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@barrelsgd/auth/server", () => api);
vi.mock("next/headers", () => ({ cookies: () => Promise.resolve(jar) }));
vi.mock("@/lib/auth-config", () => ({ getAuthConfig: () => ({}) }));
vi.mock("@/lib/env", () => ({ env: { NODE_ENV: "production" } }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("@/lib/return-to", () => ({
  getSafeReturnTo: (value: string) =>
    value.startsWith("https://admin.test/") ? value : null,
}));
vi.mock("@/lib/session", () => ({
  isAuthApiError: (error: unknown) => error instanceof AuthApiError,
  readSessionCookie: () => Promise.resolve("sess"),
  exchangeSessionForAccessToken: () =>
    Promise.resolve({ access_token: "tok", user: { id: "ann" } }),
}));

const { stepUpOptionsAction, stepUpVerifyAction } = await import("./actions");

const COOKIE = "__Host-step_up_ceremony";
const REQUEST_ID = "q".repeat(40);

beforeEach(() => {
  vi.clearAllMocks();
});

describe("stepUpOptionsAction", () => {
  it("keeps the ceremony token in a server-only __Host- cookie", async () => {
    api.authApiFetch.mockResolvedValue({
      options: { challenge: "c" },
      ceremony_token: "t".repeat(40),
    });
    expect(await stepUpOptionsAction(REQUEST_ID)).toEqual({
      ok: true,
      options: { challenge: "c" },
    });
    expect(jar.set).toHaveBeenCalledWith(
      COOKIE,
      "t".repeat(40),
      expect.objectContaining({ httpOnly: true, secure: true, path: "/" })
    );
  });
});

describe("stepUpVerifyAction", () => {
  it("deletes the ceremony cookie after use and returns to the stored address", async () => {
    jar.get.mockReturnValue({ value: "ceremony" });
    api.authApiFetch.mockResolvedValue({ return_url: "https://admin.test/" });
    expect(await stepUpVerifyAction(REQUEST_ID, { id: "c" })).toEqual({
      ok: true,
      returnUrl: "https://admin.test/",
    });
    expect(jar.delete).toHaveBeenCalledWith({
      name: COOKIE,
      path: "/",
      secure: true,
    });
  });

  it("deletes the cookie even when the API refuses", async () => {
    jar.get.mockReturnValue({ value: "ceremony" });
    api.authApiFetch.mockRejectedValue(new AuthApiError(400, "no"));
    expect(await stepUpVerifyAction(REQUEST_ID, { id: "c" })).toEqual({
      ok: false,
      reason: "failed",
    });
    expect(jar.delete).toHaveBeenCalledWith({
      name: COOKIE,
      path: "/",
      secure: true,
    });
  });

  it("refuses a return address that is not on the allowed list", async () => {
    jar.get.mockReturnValue({ value: "ceremony" });
    api.authApiFetch.mockResolvedValue({ return_url: "https://evil.test/" });
    expect(await stepUpVerifyAction(REQUEST_ID, { id: "c" })).toEqual({
      ok: false,
      reason: "failed",
    });
  });

  it("calls nothing without the cookie", async () => {
    jar.get.mockReturnValue(undefined);
    expect(await stepUpVerifyAction(REQUEST_ID, { id: "c" })).toEqual({
      ok: false,
      reason: "failed",
    });
    expect(api.authApiFetch).not.toHaveBeenCalled();
  });
});
