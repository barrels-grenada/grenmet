import { AuthApiError } from "@barrelsgd/auth";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  createPasskeyStepUpRequest: vi.fn(),
  redeemPasskeyStepUp: vi.fn(),
  verifyStepUp: vi.fn(),
}));
const jar = vi.hoisted(() => ({
  get: vi.fn(),
  set: vi.fn(),
  delete: vi.fn(),
}));
vi.mock("next/headers", () => ({ cookies: () => Promise.resolve(jar) }));
vi.mock("@/lib/auth-config", () => ({
  getAuthConfig: () => ({ authAppUrl: "https://auth.test" }),
}));
const flags = vi.hoisted(() => ({ createFlag: vi.fn(), deleteFlag: vi.fn() }));
const report = vi.hoisted(() => ({ reportError: vi.fn() }));

vi.mock("@/lib/step-up-api", () => api);
vi.mock("@/lib/flags-api", () => flags);
vi.mock("@/lib/report-error", () => report);
vi.mock("@/lib/staff-gate", () => ({
  requireGate: () =>
    Promise.resolve({ status: "staff", accessToken: "tok", email: "s@x.gd" }),
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
}));

const {
  redeemPasskeyStepUpAction,
  startPasskeyStepUpAction,
  verifyStepUpAction,
} = await import("./step-up-actions");

const IDLE = { outcome: "idle" } as const;

function code(value: string): FormData {
  const data = new FormData();
  data.set("code", value);
  return data;
}

describe("verifyStepUpAction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("verifies a six-digit code and reports the window the API granted", async () => {
    api.verifyStepUp.mockResolvedValue({
      expires_at: "2026-12-02T10:30:00Z",
      step_up_verified_at: "2026-12-02T10:00:00Z",
    });
    const state = await verifyStepUpAction(IDLE, code("123 456"));
    expect(api.verifyStepUp).toHaveBeenCalledWith("tok", { code: "123456" });
    expect(state).toStrictEqual({ outcome: "verified", minutes: 30 });
  });

  it("never runs the action that needed the step-up", async () => {
    api.verifyStepUp.mockResolvedValue({
      expires_at: "2026-12-02T10:10:00Z",
      step_up_verified_at: "2026-12-02T10:00:00Z",
    });
    await verifyStepUpAction(IDLE, code("123456"));
    expect(flags.createFlag).not.toHaveBeenCalled();
    expect(flags.deleteFlag).not.toHaveBeenCalled();
    expect(api.verifyStepUp).toHaveBeenCalledOnce();
  });

  it("refuses a malformed code without calling the API", async () => {
    const state = await verifyStepUpAction(IDLE, code("12"));
    expect(api.verifyStepUp).not.toHaveBeenCalled();
    expect(state).toEqual({ outcome: "malformed" });
  });

  it("shows a wrong code as a wrong-code outcome, not a fault", async () => {
    api.verifyStepUp.mockRejectedValue(
      new AuthApiError(400, "Invalid or expired authenticator code")
    );
    const state = await verifyStepUpAction(IDLE, code("000000"));
    expect(state).toEqual({ outcome: "wrong-code" });
    expect(report.reportError).not.toHaveBeenCalled();
  });

  it("shows the lockout as a locked outcome", async () => {
    api.verifyStepUp.mockRejectedValue(new AuthApiError(429, "Locked"));
    const state = await verifyStepUpAction(IDLE, code("123456"));
    expect(state).toEqual({ outcome: "locked" });
  });

  it("reports a server fault and shows a generic failure", async () => {
    const fault = new AuthApiError(500, "Server error");
    api.verifyStepUp.mockRejectedValue(fault);
    const state = await verifyStepUpAction(IDLE, code("123456"));
    expect(state).toEqual({ outcome: "failed" });
    expect(report.reportError).toHaveBeenCalledWith(fault, "admin-step-up");
  });
});

describe("passkey step-up", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  const REQUEST_ID = "r".repeat(40);

  it("asks the API for a request and sends the person to the auth page", async () => {
    api.createPasskeyStepUpRequest.mockResolvedValue({
      request_id: REQUEST_ID,
      auth_url: "https://auth.test/step-up",
      expires_in_seconds: 300,
    });
    await expect(startPasskeyStepUpAction(IDLE)).rejects.toThrow(
      `REDIRECT:https://auth.test/step-up#request=${REQUEST_ID}`
    );
    expect(api.createPasskeyStepUpRequest).toHaveBeenCalledWith("tok", {
      action: "other_admin",
    });
    expect(jar.set).toHaveBeenCalledWith(
      "__Host-admin_passkey_step_up",
      REQUEST_ID,
      expect.objectContaining({ httpOnly: true })
    );
  });

  it("never follows an auth_url on another site", async () => {
    api.createPasskeyStepUpRequest.mockResolvedValue({
      request_id: REQUEST_ID,
      auth_url: "https://evil.test/step-up",
      expires_in_seconds: 300,
    });
    expect(await startPasskeyStepUpAction(IDLE)).toEqual({ outcome: "failed" });
    expect(jar.set).not.toHaveBeenCalled();
  });

  it("says a passkey step-up is unavailable on a 403", async () => {
    api.createPasskeyStepUpRequest.mockRejectedValue(
      new AuthApiError(403, "no passkey")
    );
    expect(await startPasskeyStepUpAction(IDLE)).toEqual({
      outcome: "passkey-unavailable",
    });
  });

  it("redeems the request from the cookie once and reports the window", async () => {
    jar.get.mockReturnValue({ value: REQUEST_ID });
    api.redeemPasskeyStepUp.mockResolvedValue({
      expires_at: "2026-12-02T10:10:00Z",
      step_up_verified_at: "2026-12-02T10:00:00Z",
    });
    expect(await redeemPasskeyStepUpAction()).toEqual({
      outcome: "verified",
      minutes: 10,
    });
    expect(api.redeemPasskeyStepUp).toHaveBeenCalledWith("tok", {
      request_id: REQUEST_ID,
    });
    expect(jar.delete).toHaveBeenCalledWith({
      name: "__Host-admin_passkey_step_up",
      path: "/",
      secure: true,
    });
  });

  it("redeems nothing without the cookie", async () => {
    jar.get.mockReturnValue(undefined);
    expect(await redeemPasskeyStepUpAction()).toEqual({ outcome: "idle" });
    expect(api.redeemPasskeyStepUp).not.toHaveBeenCalled();
  });
});
