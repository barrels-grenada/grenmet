import { AuthApiError } from "@barrelsgd/auth";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  authPageUrl: vi.fn(),
  createPasskeyStepUpRequest: vi.fn(),
  redeemPasskeyStepUp: vi.fn(),
  sessionAccessToken: vi.fn(),
}));
const jar = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), delete: vi.fn() }));
const report = vi.hoisted(() => ({ reportError: vi.fn() }));

vi.mock("next/headers", () => ({ cookies: () => Promise.resolve(jar) }));
vi.mock("@/lib/passkey-step-up", () => ({
  PASSKEY_REQUEST_COOKIE: "__Host-gaa_admin_passkey_step_up",
  PASSKEY_REQUEST_SECONDS: 300,
  ...api,
}));
vi.mock("@/lib/report-error", () => report);

const { redeemPasskeyStepUpAction, startPasskeyStepUpAction } = await import(
  "./passkey-step-up-actions"
);

function apiError(status: number) {
  return new AuthApiError(status, "refused", []);
}

beforeEach(() => {
  vi.clearAllMocks();
  api.sessionAccessToken.mockResolvedValue("tok-1");
});

describe("startPasskeyStepUpAction", () => {
  it("keeps the request id in a server-only cookie and returns the auth page", async () => {
    api.createPasskeyStepUpRequest.mockResolvedValue({
      auth_url: "https://auth.test/step-up",
      request_id: "req-1",
    });
    api.authPageUrl.mockReturnValue("https://auth.test/step-up#request=req-1");
    expect(await startPasskeyStepUpAction("view_pay")).toEqual({
      outcome: "redirect",
      url: "https://auth.test/step-up#request=req-1",
    });
    expect(jar.set).toHaveBeenCalledWith(
      "__Host-gaa_admin_passkey_step_up",
      "req-1",
      expect.objectContaining({ httpOnly: true, secure: true, path: "/" })
    );
  });

  it("asks the API for the action the caller named, so the auth page words the right thing", async () => {
    api.createPasskeyStepUpRequest.mockResolvedValue({
      auth_url: "https://auth.test/step-up",
      request_id: "req-1",
    });
    api.authPageUrl.mockReturnValue("https://auth.test/step-up#request=req-1");
    await startPasskeyStepUpAction("other_admin");
    expect(api.createPasskeyStepUpRequest).toHaveBeenCalledWith(
      "tok-1",
      "other_admin"
    );
  });

  it("refuses an action key it does not offer, without calling the API", async () => {
    const result = await startPasskeyStepUpAction(
      "move_money" as unknown as "view_pay"
    );
    expect(result).toEqual({ outcome: "failed" });
    expect(api.createPasskeyStepUpRequest).not.toHaveBeenCalled();
  });

  it("does not leave for an address outside the auth site, and sets no cookie", async () => {
    api.createPasskeyStepUpRequest.mockResolvedValue({
      auth_url: "https://evil.test/step-up",
      request_id: "req-1",
    });
    api.authPageUrl.mockReturnValue(null);
    expect(await startPasskeyStepUpAction("view_pay")).toEqual({
      outcome: "failed",
    });
    expect(jar.set).not.toHaveBeenCalled();
  });

  it("says a passkey is unavailable when the API refuses (403, or the flag is off)", async () => {
    for (const status of [403, 404]) {
      api.createPasskeyStepUpRequest.mockRejectedValue(apiError(status));
      expect(await startPasskeyStepUpAction("view_pay")).toEqual({
        outcome: "unavailable",
      });
    }
    expect(report.reportError).not.toHaveBeenCalled();
  });

  it("reports a server fault and shows the generic failure", async () => {
    api.createPasskeyStepUpRequest.mockRejectedValue(apiError(500));
    expect(await startPasskeyStepUpAction("view_pay")).toEqual({
      outcome: "failed",
    });
    expect(report.reportError).toHaveBeenCalledOnce();
  });

  it("fails without calling the API when the session has ended", async () => {
    api.sessionAccessToken.mockResolvedValue(null);
    expect(await startPasskeyStepUpAction("view_pay")).toEqual({
      outcome: "failed",
    });
    expect(api.createPasskeyStepUpRequest).not.toHaveBeenCalled();
  });
});

describe("redeemPasskeyStepUpAction", () => {
  it("does nothing when this browser sent no request", async () => {
    jar.get.mockReturnValue(undefined);
    expect(await redeemPasskeyStepUpAction()).toBe("idle");
    expect(api.redeemPasskeyStepUp).not.toHaveBeenCalled();
  });

  it("redeems the request once and drops the cookie", async () => {
    jar.get.mockReturnValue({ value: "req-1" });
    api.redeemPasskeyStepUp.mockResolvedValue({});
    expect(await redeemPasskeyStepUpAction()).toBe("verified");
    expect(api.redeemPasskeyStepUp).toHaveBeenCalledWith("tok-1", "req-1");
    expect(jar.delete).toHaveBeenCalledOnce();
  });

  it("drops the cookie and fails when the API refuses it", async () => {
    jar.get.mockReturnValue({ value: "req-1" });
    api.redeemPasskeyStepUp.mockRejectedValue(apiError(400));
    expect(await redeemPasskeyStepUpAction()).toBe("failed");
    expect(jar.delete).toHaveBeenCalledOnce();
  });
});
