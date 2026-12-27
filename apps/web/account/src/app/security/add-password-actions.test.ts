import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  isApiError: (value: unknown) =>
    typeof value === "object" && value !== null && "status" in value,
}));
vi.mock("@barrelsgd/auth", () => ({ isAuthApiError: mocks.isApiError }));
vi.mock("@barrelsgd/auth/server", () => ({
  authApiFetch: mocks.fetch,
  clearSessionCookie: vi.fn(),
  exchangeSessionForAccessToken: vi.fn(async () => ({
    access_token: "tok",
    user: { id: "11111111-1111-4111-8111-111111111111" },
  })),
  readSessionCookie: vi.fn(async () => "cookie"),
}));
vi.mock("@barrelsgd/api-client", () => ({
  authGetAccountSecurity: vi.fn(),
  authReplaceRecoveryCodes: vi.fn(),
  authRevokeSecuritySession: vi.fn(),
  authTwofaActivate: vi.fn(),
  authTwofaDisable: vi.fn(),
  authTwofaSetup: vi.fn(),
  authUpdatePasswordMe: vi.fn(),
  createClient: vi.fn(),
  messageSchema: { parse: (value: unknown) => value },
  userPublicSchema: { parse: (value: unknown) => value },
}));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/auth-config", () => ({
  getAuthConfig: () => ({
    authApiBaseUrl: "http://api",
    authApiPrefix: "/api/v1",
  }),
}));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

import { addAccountPassword, sendAddPasswordCodeAction } from "./actions";

const ANN = "11111111-1111-4111-8111-111111111111";
const BEN = "22222222-2222-4222-8222-222222222222";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("addAccountPassword", () => {
  it("posts the new password, and the code only when there is one", async () => {
    mocks.fetch.mockResolvedValue({ message: "Password added" });
    expect(
      await addAccountPassword("pw-long-enough-01", undefined, ANN)
    ).toEqual({
      status: "added",
    });
    expect(mocks.fetch.mock.calls[0]?.[1]).toBe("/auth/users/me/password");
    expect(mocks.fetch.mock.calls[0]?.[3]).toMatchObject({
      body: { new_password: "pw-long-enough-01" },
      method: "POST",
    });
    await addAccountPassword("pw-long-enough-01", "123456", ANN);
    expect(mocks.fetch.mock.calls[1]?.[3].body).toEqual({
      email_code: "123456",
      new_password: "pw-long-enough-01",
    });
  });

  it("turns the API's password_proof_required into a request for a code", async () => {
    mocks.fetch.mockRejectedValue({
      code: "password_proof_required",
      detail: "Enter the code",
      status: 403,
    });
    expect(
      await addAccountPassword("pw-long-enough-01", undefined, ANN)
    ).toEqual({
      status: "needs_code",
    });
  });

  it("passes a client-safe reason through and hides server faults", async () => {
    mocks.fetch.mockRejectedValueOnce({ detail: "Wrong code.", status: 400 });
    expect(
      await addAccountPassword("pw-long-enough-01", "000000", ANN)
    ).toEqual({
      error: "Wrong code.",
      status: "error",
    });
    mocks.fetch.mockRejectedValueOnce({
      detail: "boom internals",
      status: 500,
    });
    expect(
      await addAccountPassword("pw-long-enough-01", undefined, ANN)
    ).toEqual({
      error: "Unable to add your password. Try again.",
      status: "error",
    });
    mocks.fetch.mockRejectedValueOnce({ detail: "slow down", status: 429 });
    expect(
      await addAccountPassword("pw-long-enough-01", undefined, ANN)
    ).toMatchObject({
      status: "error",
    });
  });
});

describe("sendAddPasswordCodeAction", () => {
  it("reports a sent code, and a refusal without a sent flag", async () => {
    mocks.fetch.mockResolvedValueOnce({ message: "sent" });
    expect(await sendAddPasswordCodeAction(ANN)).toEqual({
      codeSent: true,
      error: null,
    });
    mocks.fetch.mockRejectedValueOnce({ detail: "Wait a minute", status: 429 });
    expect(await sendAddPasswordCodeAction(ANN)).toEqual({
      codeSent: false,
      error: "Wait a minute",
    });
  });
});

it.each([
  [BEN, "another account is signed in now"],
  ["", "this page is out of date"],
])("adds nothing and sends no code for a page of %j", async (account, why) => {
  expect(
    await addAccountPassword("pw-long-enough-01", "123456", account)
  ).toEqual({
    status: "error",
    error: expect.stringContaining(`Nothing was changed: ${why}`),
  });
  expect(await sendAddPasswordCodeAction(account)).toEqual({
    error: expect.stringContaining(`No code was sent: ${why}`),
    codeSent: false,
  });
  expect(mocks.fetch).not.toHaveBeenCalled();
});
