import { AuthApiError } from "@barrelsgd/auth";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ authApiFetch: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@barrelsgd/auth/server", () => api);
vi.mock("./auth-config", () => ({ getAuthConfig: () => ({}) }));

const { startHandoff } = await import("./handoff");

const REQUEST = { app: "barrels-admin", state: "s".repeat(32) };

beforeEach(() => vi.clearAllMocks());

describe("startHandoff for a passkey holder without an authenticator app", () => {
  it("sends them to the two-step screen, not to a dead end", async () => {
    const error = new AuthApiError(
      403,
      "Sign in on auth.barrels.gd with your authenticator, then open Barrels admin again."
    );
    error.code = "authenticator_required";
    api.authApiFetch.mockRejectedValue(error);
    expect(await startHandoff(REQUEST, "session")).toEqual({
      kind: "mfa-sign-in",
    });
  });
});
