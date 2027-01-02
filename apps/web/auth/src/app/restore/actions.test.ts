import { AuthApiError } from "@barrelsgd/auth";
import { beforeEach, describe, expect, it, vi } from "vitest";

// One stand-in for the four generated operations, told apart by name.
const apiCall = vi.hoisted(() => vi.fn());
vi.mock("@barrelsgd/api-client", async (importOriginal) => {
  const operation = (name: string) => (options: { body: unknown }) =>
    apiCall(name, options.body);
  return {
    ...(await importOriginal<typeof import("@barrelsgd/api-client")>()),
    authCheckClosedAccount: operation("check"),
    authRestoreClosedAccount: operation("restore"),
    authSendClosedAccountCode: operation("code"),
    authWipeClosedAccount: operation("wipe"),
  };
});
vi.mock("@barrelsgd/auth/server", () => ({ requestApiClient: vi.fn() }));
vi.mock("@/lib/auth-config", () => ({ getAuthConfig: () => ({}) }));
const reportError = vi.hoisted(() => vi.fn());
vi.mock("@/lib/report-error", () => ({ reportError }));
vi.mock("@/lib/session", async () => ({
  isAuthApiError: (await import("@barrelsgd/auth")).isAuthApiError,
}));
const cookie = vi.hoisted(() => ({
  forgetProof: vi.fn(),
  readProof: vi.fn(),
  rememberProof: vi.fn(),
}));
vi.mock("@/lib/closed-account-cookie", () => cookie);

import { restoreAction } from "./actions";
import type { RestoreState } from "./restore-state";
import { RESTORE_START } from "./restore-state";

const EMAIL = "ann@example.com";
const PROOF = "p".repeat(43);
const UNTIL = "2027-01-31T02:30:00Z";
const TEN_MINUTES = /ten minutes/u;
const TOO_MANY = /Too many attempts/u;
const NO_LONGER = /can no longer be restored/u;
const NOT_NOW = /not available right now/u;
const MAYBE_OPEN = /may be open again already\. Look for an email/u;
const MAYBE_DELETED = /may be deleted already\. Look for an email/u;

function form(values: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

function refusal(status: number, detail = "no", code?: string) {
  return new AuthApiError(status, detail, [], code);
}

const CODE: RestoreState = { email: EMAIL, error: null, step: "code" };
const CHOOSE: RestoreState = {
  email: EMAIL,
  error: null,
  restorableUntil: UNTIL,
  step: "choose",
};

beforeEach(() => {
  vi.resetAllMocks();
  cookie.readProof.mockResolvedValue(PROOF);
  apiCall.mockResolvedValue({ data: { message: "ok" } });
});

const sent = () => {
  const [operation, body] = apiCall.mock.calls[0] ?? [];
  return { body, operation };
};

describe("restoreAction", () => {
  it("asks for a code and says the same whatever the address is", async () => {
    const state = await restoreAction(
      RESTORE_START,
      form({ email: ` ${EMAIL.toUpperCase()} `, intent: "send" })
    );
    expect(sent()).toEqual({
      body: { email: EMAIL },
      operation: "code",
    });
    expect(state).toMatchObject({ email: EMAIL, error: null, step: "code" });
    expect(state.resendAfterSeconds).toBeGreaterThan(0);
  });

  it("keeps the proof in the cookie, never in what the page gets", async () => {
    apiCall.mockResolvedValue({
      data: { proof: PROOF, restorable_until: UNTIL },
    });
    const state = await restoreAction(
      CODE,
      form({ code: "123456", intent: "check" })
    );
    expect(cookie.rememberProof).toHaveBeenCalledWith(
      { email: EMAIL, restorableUntil: UNTIL },
      PROOF
    );
    expect(state).toEqual(CHOOSE);
    expect(JSON.stringify(state)).not.toContain(PROOF);
  });

  it("asks for the authenticator, then sends both codes", async () => {
    apiCall.mockRejectedValueOnce(
      refusal(400, "Enter the code", "second_step_required")
    );
    const second = await restoreAction(
      CODE,
      form({ code: "123456", intent: "check" })
    );
    expect(second).toEqual({
      code: "123456",
      email: EMAIL,
      error: null,
      step: "second",
    });
    apiCall.mockClear();
    apiCall.mockResolvedValue({
      data: { proof: PROOF, restorable_until: UNTIL },
    });
    const state = await restoreAction(
      second,
      form({ intent: "check", totp_code: "654321" })
    );
    expect(sent().body).toEqual({
      code: "123456",
      email: EMAIL,
      totp_code: "654321",
    });
    expect(state.step).toBe("choose");
  });

  it("stays on the step of the code that was wrong", async () => {
    apiCall.mockRejectedValue(refusal(400));
    const first = await restoreAction(
      CODE,
      form({ code: "000000", intent: "check" })
    );
    expect(first.step).toBe("code");
    expect(first.error).toBeTruthy();
    const second = await restoreAction(
      { ...CODE, code: "123456", step: "second" },
      form({ intent: "check", totp_code: "000000" })
    );
    expect(second).toMatchObject({ code: "123456", step: "second" });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("restores with the proof, once", async () => {
    const state = await restoreAction(CHOOSE, form({ intent: "restore" }));
    expect(sent()).toEqual({
      body: { closed_by_someone_else: false, proof: PROOF },
      operation: "restore",
    });
    expect(cookie.readProof).toHaveBeenCalledWith({
      email: EMAIL,
      restorableUntil: UNTIL,
    });
    expect(cookie.forgetProof).toHaveBeenCalledOnce();
    expect(state.step).toBe("restored");
  });

  it("says that somebody else deleted it", async () => {
    await restoreAction(
      CHOOSE,
      form({ closed_by_someone_else: "on", intent: "restore" })
    );
    expect(sent().body).toMatchObject({ closed_by_someone_else: true });
  });

  it("deletes now only after the typed word", async () => {
    const refused = await restoreAction(
      CHOOSE,
      form({ confirmation: "delete", intent: "wipe" })
    );
    expect(refused.step).toBe("choose");
    expect(apiCall).not.toHaveBeenCalled();
    const state = await restoreAction(
      CHOOSE,
      form({ confirmation: "DELETE", intent: "wipe" })
    );
    expect(sent()).toEqual({
      body: { proof: PROOF },
      operation: "wipe",
    });
    expect(state.step).toBe("wiped");
  });

  it("starts again when the ten minutes are over", async () => {
    cookie.readProof.mockResolvedValue(null);
    const state = await restoreAction(CHOOSE, form({ intent: "restore" }));
    expect(apiCall).not.toHaveBeenCalled();
    expect(state.step).toBe("email");
    expect(state.error).toMatch(TEN_MINUTES);
  });

  it.each([
    [400, "email", TEN_MINUTES],
    [409, "email", NO_LONGER],
    [429, "choose", TOO_MANY],
    [503, "choose", MAYBE_OPEN],
    [404, "choose", NOT_NOW],
  ] as const)("answers a %i on restoring", async (status, step, words) => {
    apiCall.mockRejectedValue(refusal(status));
    const state = await restoreAction(CHOOSE, form({ intent: "restore" }));
    expect(state.step).toBe(step);
    expect(state.error).toMatch(words);
  });

  it("does not say that nothing happened when a deletion gets no answer", async () => {
    apiCall.mockRejectedValue(new TypeError("fetch failed"));
    const state = await restoreAction(
      CHOOSE,
      form({ confirmation: "DELETE", intent: "wipe" })
    );
    expect(state.step).toBe("choose");
    expect(state.error).toMatch(MAYBE_DELETED);
  });

  it("shows the reason when an employed person deletes now", async () => {
    apiCall.mockRejectedValue(refusal(403, "Contact HR first."));
    const state = await restoreAction(
      CHOOSE,
      form({ confirmation: "DELETE", intent: "wipe" })
    );
    expect(state).toEqual({ ...CHOOSE, error: "Contact HR first." });
  });
});
