import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  cookie: vi.fn(),
  exchange: vi.fn(),
  client: vi.fn(),
  security: vi.fn(),
  apiFetch: vi.fn(),
  clear: vi.fn(),
  password: vi.fn(),
  disable: vi.fn(),
  sendCode: vi.fn(),
  codes: vi.fn(),
  activate: vi.fn(),
  setup: vi.fn(),
}));
vi.mock("@barrelsgd/auth", () => ({
  isAuthApiError: (error: unknown) =>
    typeof error === "object" && error !== null && "detail" in error,
}));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  },
}));
vi.mock("@barrelsgd/auth/server", () => ({
  authApiFetch: mocks.apiFetch,
  clearSessionCookie: mocks.clear,
  exchangeSessionForAccessToken: mocks.exchange,
  logoutAllSessions: vi.fn(),
  readSessionCookie: mocks.cookie,
}));
vi.mock("@barrelsgd/api-client", () => ({
  createClient: mocks.client,
  authGetAccountSecurity: mocks.security,
  authReplaceRecoveryCodes: mocks.codes,
  authRevokeSecuritySession: vi.fn(),
  authTwofaActivate: mocks.activate,
  authTwofaDisable: mocks.disable,
  authTwofaSendCode: mocks.sendCode,
  authTwofaSetup: mocks.setup,
  authUpdatePasswordMe: mocks.password,
}));
vi.mock("@/lib/auth-config", () => ({
  getAuthConfig: () => ({
    authApiBaseUrl: "http://api",
    authApiPrefix: "/api/v1",
  }),
  getSignedOutUrl: () => "http://auth.test/signed-out?app=account",
}));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.cookie.mockResolvedValue("session-token");
  mocks.security.mockReturnValue({ unwrap: async () => ({ sessions: [] }) });
});

const ANN = "11111111-1111-4111-8111-111111111111";
const BEN = "22222222-2222-4222-8222-222222222222";

import {
  activateMfa,
  beginMfa,
  changeAccountPassword,
  changeEmailAction,
  disableMfa,
  disableMfaWithRecoveryCode,
  loadSecurity,
  replaceRecoveryCodes,
  revokeSecuritySession,
  sendDisableCodeAction,
} from "./actions";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.cookie.mockResolvedValue("owned-session");
  mocks.client.mockImplementation(() => ({
    interceptors: { request: { use: vi.fn() }, error: { use: vi.fn() } },
  }));
  mocks.security.mockReturnValue({
    unwrap: () => Promise.resolve({ totp_enabled: true }),
  });
});
it("reports session proof separately from enrolment and uses only that session's token", async () => {
  mocks.exchange.mockResolvedValueOnce({
    access_token: "first-user-token",
    session: { mfa_verified_at: null },
  });
  expect((await loadSecurity()).current_session_mfa_verified).toBe(false);
  mocks.exchange.mockResolvedValueOnce({
    access_token: "second-user-token",
    session: { mfa_verified_at: "2026-10-07T12:00:00Z" },
  });
  expect((await loadSecurity()).current_session_mfa_verified).toBe(true);
  expect(mocks.exchange).toHaveBeenCalledTimes(2);
  expect(
    mocks.client.mock.calls.map(([config]) => config.headers.Authorization)
  ).toEqual(["Bearer first-user-token", "Bearer second-user-token"]);
});

it("asks the user to wait when a security route is rate limited, and keeps the generic message otherwise", async () => {
  const errorUse = vi.fn();
  mocks.client.mockImplementation(() => ({
    interceptors: { request: { use: vi.fn() }, error: { use: errorUse } },
  }));
  mocks.exchange.mockResolvedValueOnce({
    access_token: "limited-user-token",
    session: { mfa_verified_at: null },
  });
  await loadSecurity();
  const handler = errorUse.mock.calls[0]?.[0] as (error: {
    status: number;
  }) => never;
  // A lockout lasts longer than a minute, so the copy must not promise one.
  expect(() => handler({ status: 429 })).toThrow(
    "Too many attempts. Wait a few minutes and try again."
  );
  expect(() => handler({ status: 500 })).toThrow(
    "Unable to update security settings. Check your code and try again."
  );
});

/** The error interceptor `securityClient` registers, so a test can raise the API's refusals. */
function refuseWith(status: number, data: unknown) {
  let intercept: (error: unknown) => never = () => {
    throw new Error("no interceptor");
  };
  mocks.client.mockImplementation(() => ({
    interceptors: {
      request: { use: vi.fn() },
      error: {
        use: (handler: (error: unknown) => never) => {
          intercept = handler;
        },
      },
    },
  }));
  return () =>
    Promise.resolve().then(() => {
      intercept({ status, data });
    });
}

const RECENT_REFUSAL = { code: "recent_sign_in_required", detail: "Sign in" };

it("changes the password with only the new one and keeps the session cookie", async () => {
  mocks.exchange.mockResolvedValue({
    access_token: "token",
    user: { id: ANN },
  });
  mocks.password.mockReturnValue({ unwrap: async () => ({ message: "ok" }) });
  const result = await changeAccountPassword("new-password-4567", ANN);
  expect(result.status).toBe("ok");
  expect(mocks.password.mock.calls[0]?.[0].body).toEqual({
    new_password: "new-password-4567",
  });
  expect(mocks.clear).not.toHaveBeenCalled();
});

it("asks for Confirm it's you when the API wants a fresher sign-in", async () => {
  mocks.exchange.mockResolvedValue({
    access_token: "token",
    user: { id: ANN },
  });
  const raise = refuseWith(403, RECENT_REFUSAL);
  mocks.password.mockReturnValue({ unwrap: raise });
  const result = await changeAccountPassword("new-password-4567", ANN);
  expect(result.status).toBe("confirm");
  mocks.disable.mockReturnValue({ unwrap: raise });
  expect((await disableMfa(ANN)).status).toBe("confirm");
});

it("does not treat any other 403 as a request to confirm", async () => {
  mocks.exchange.mockResolvedValue({
    access_token: "token",
    user: { id: ANN },
  });
  mocks.password.mockReturnValue({
    unwrap: refuseWith(403, { code: "something_else" }),
  });
  const result = await changeAccountPassword("new-password-4567", ANN);
  expect(result).toEqual({
    status: "error",
    message: "That did not work. Try again in a moment.",
  });
});

it("passes the wait-a-few-minutes sentence through for a rate limit", async () => {
  mocks.exchange.mockResolvedValue({
    access_token: "token",
    user: { id: ANN },
  });
  mocks.password.mockReturnValue({ unwrap: refuseWith(429, {}) });
  const result = await changeAccountPassword("new-password-4567", ANN);
  expect(result).toEqual({
    status: "error",
    message: "Too many attempts. Wait a few minutes and try again.",
  });
});

it("asks for a code to the new address first and changes nothing yet", async () => {
  mocks.cookie.mockResolvedValue("session-token");
  mocks.exchange.mockResolvedValue({
    access_token: "token",
    user: { id: ANN },
  });
  mocks.apiFetch.mockResolvedValue({});
  const form = new FormData();
  form.set("account", ANN);
  form.set("email", " new@example.com ");
  const state = await changeEmailAction({ error: null, codeSent: false }, form);
  expect(state.codeSent).toBe(true);
  expect(mocks.apiFetch).toHaveBeenCalledTimes(1);
  expect(mocks.apiFetch.mock.calls[0]?.[1]).toBe(
    "/auth/users/me/email-change/code"
  );
  expect(mocks.apiFetch.mock.calls[0]?.[3]).toMatchObject({
    body: { email: "new@example.com" },
    method: "POST",
  });
});

it("sends the code with the change, keeps the cookie and lands on the notice", async () => {
  mocks.cookie.mockResolvedValue("session-token");
  mocks.exchange.mockResolvedValue({
    access_token: "token",
    user: { id: ANN },
  });
  mocks.apiFetch.mockResolvedValue({});
  const form = new FormData();
  form.set("account", ANN);
  form.set("email", "new@example.com");
  form.set("email_code", " 123456 ");
  await expect(
    changeEmailAction({ error: null, codeSent: true }, form)
  ).rejects.toThrow("redirect:/security?notice=email-changed");
  expect(mocks.apiFetch.mock.calls[0]?.[1]).toBe("/auth/users/me");
  expect(mocks.apiFetch.mock.calls[0]?.[3]).toMatchObject({
    body: { email: "new@example.com", email_code: "123456" },
    method: "PATCH",
  });
  expect(mocks.clear).not.toHaveBeenCalled();
});

it("returns a confirm request, not an error, for an old sign-in", async () => {
  mocks.cookie.mockResolvedValue("session-token");
  mocks.exchange.mockResolvedValue({
    access_token: "token",
    user: { id: ANN },
  });
  mocks.apiFetch.mockRejectedValue({
    status: 403,
    code: "recent_sign_in_required",
    detail: "Sign in again",
  });
  const form = new FormData();
  form.set("account", ANN);
  form.set("email", "new@example.com");
  const state = await changeEmailAction({ error: null, codeSent: false }, form);
  expect(state.error).toBeNull();
  expect(state.confirm).toBeTruthy();
});

it("shows the API's sentence for a wrong code and keeps the code step open", async () => {
  mocks.cookie.mockResolvedValue("session-token");
  mocks.exchange.mockResolvedValue({
    access_token: "token",
    user: { id: ANN },
  });
  mocks.apiFetch.mockRejectedValue({
    status: 400,
    detail: "That code is wrong or has expired. Request a new one.",
  });
  const form = new FormData();
  form.set("account", ANN);
  form.set("email", "new@example.com");
  form.set("email_code", "000000");
  const state = await changeEmailAction({ error: null, codeSent: true }, form);
  expect(state.error).toBe(
    "That code is wrong or has expired. Request a new one."
  );
  expect(state.codeSent).toBe(true);
});

it("turns two-step off with the password and a recovery code in the body", async () => {
  mocks.exchange.mockResolvedValue({
    access_token: "token",
    user: { id: ANN },
  });
  mocks.disable.mockReturnValue({ unwrap: async () => ({ enabled: false }) });
  const result = await disableMfaWithRecoveryCode(
    {
      password: "secret-password",
      recoveryCode: "RECOVERY-1",
    },
    ANN
  );
  expect(result.status).toBe("ok");
  expect(mocks.disable.mock.calls[0]?.[0].body).toEqual({
    code: "RECOVERY-1",
    password: "secret-password",
    email_code: undefined,
  });
});

it("answers a refused recovery-code proof with one sentence that holds no input", async () => {
  mocks.exchange.mockResolvedValue({
    access_token: "token",
    user: { id: ANN },
  });
  mocks.disable.mockReturnValue({
    unwrap: () =>
      Promise.reject(new Error("Unable to update security settings.")),
  });
  const result = await disableMfaWithRecoveryCode(
    {
      emailCode: "123456",
      recoveryCode: "RECOVERY-1",
    },
    ANN
  );
  expect(result.status).toBe("error");
  expect(JSON.stringify(result)).not.toContain("RECOVERY-1");
});

it("emails the disable code and reports a failed send", async () => {
  mocks.exchange.mockResolvedValue({
    access_token: "token",
    user: { id: ANN },
  });
  mocks.sendCode.mockReturnValue({ unwrap: async () => ({ message: "ok" }) });
  expect(await sendDisableCodeAction(ANN)).toEqual({
    error: null,
    codeSent: true,
  });
  mocks.sendCode.mockReturnValue({
    unwrap: () => Promise.reject(new Error("boom")),
  });
  expect(await sendDisableCodeAction(ANN)).toMatchObject({ codeSent: false });
});

describe.each([
  ["another account", BEN, "another account is signed in now"],
  ["no account", "", "this page is out of date"],
])("a page that was opened for %s", (_, account, why) => {
  const message = expect.stringContaining(`Nothing was changed: ${why}`);
  beforeEach(() => {
    mocks.exchange.mockResolvedValue({
      access_token: "token",
      user: { id: ANN },
    });
  });

  it("reads no devices", async () => {
    await expect(loadSecurity(account)).rejects.toThrow("Nothing was changed");
    expect(mocks.security).not.toHaveBeenCalled();
  });

  it("changes no password", async () => {
    expect(await changeAccountPassword("new-password-4567", account)).toEqual({
      status: "error",
      message,
      unchanged: true,
    });
    expect(mocks.password).not.toHaveBeenCalled();
  });

  it.each([
    ["sends no code to a new address", ""],
    ["changes no address", "123456"],
  ])("%s", async (_name, emailCode) => {
    const form = new FormData();
    form.set("account", account);
    form.set("email", "new@example.com");
    form.set("email_code", emailCode);
    expect(
      await changeEmailAction({ error: null, codeSent: false }, form)
    ).toEqual({ error: message, codeSent: emailCode !== "" });
    expect(mocks.apiFetch).not.toHaveBeenCalled();
  });

  it.each([
    ["starts no two-step", () => beginMfa(account)],
    ["signs no device out", () => revokeSecuritySession("s1", account)],
    ["turns no two-step on", () => activateMfa("123456", undefined, account)],
    ["makes no recovery codes", () => replaceRecoveryCodes(account)],
    ["turns no two-step off", () => disableMfa(account)],
    [
      "turns no two-step off with a recovery code",
      () =>
        disableMfaWithRecoveryCode(
          { password: "secret-password", recoveryCode: "RECOVERY-1" },
          account
        ),
    ],
  ])("%s, and says that nothing changed", async (_name, act) => {
    expect(await act()).toEqual({ status: "error", message, unchanged: true });
    for (const call of [
      mocks.setup,
      mocks.activate,
      mocks.codes,
      mocks.disable,
    ]) {
      expect(call).not.toHaveBeenCalled();
    }
  });

  it("sends no code to turn two-step off", async () => {
    expect(await sendDisableCodeAction(account)).toEqual({
      error: expect.stringContaining(`No code was sent: ${why}`),
      codeSent: false,
    });
    expect(mocks.sendCode).not.toHaveBeenCalled();
  });
});

it("turns two-step on with the token of the page's account, and a wrong code still throws", async () => {
  mocks.exchange.mockResolvedValue({
    access_token: "token",
    user: { id: ANN },
  });
  mocks.activate.mockReturnValueOnce({
    unwrap: async () => ({ recovery_codes: ["ONE"] }),
  });
  expect(await activateMfa("123456", undefined, ANN)).toEqual({
    status: "ok",
    value: { recovery_codes: ["ONE"] },
  });
  mocks.activate.mockReturnValueOnce({
    unwrap: () => Promise.reject(new Error("wrong code")),
  });
  await expect(activateMfa("000000", undefined, ANN)).rejects.toThrow(
    "wrong code"
  );
});

it("uses the token of the very session that it checked, never a later one", async () => {
  // Ben signs in right after the check: a second look at the session would be Ben's.
  mocks.exchange.mockReset();
  mocks.exchange
    .mockResolvedValueOnce({ access_token: "ann-token", user: { id: ANN } })
    .mockResolvedValue({ access_token: "ben-token", user: { id: BEN } });
  mocks.password.mockReturnValue({ unwrap: async () => ({ message: "ok" }) });
  expect((await changeAccountPassword("new-password-4567", ANN)).status).toBe(
    "ok"
  );
  expect(mocks.exchange).toHaveBeenCalledOnce();
  expect(
    mocks.client.mock.calls.map(([config]) => config.headers.Authorization)
  ).toEqual(["Bearer ann-token"]);

  // The other way round: a page of Ann never gets Ben's token.
  expect((await changeAccountPassword("new-password-4567", ANN)).status).toBe(
    "error"
  );
  expect(mocks.password).toHaveBeenCalledOnce();
});
