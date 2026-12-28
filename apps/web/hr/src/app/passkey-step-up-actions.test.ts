import { AuthApiError } from "@barrelsgd/auth";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  authPageUrl: vi.fn(),
  createPasskeyStepUpRequest: vi.fn(),
  redeemPasskeyStepUp: vi.fn(),
}));
const jar = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), delete: vi.fn() }));
const report = vi.hoisted(() => ({ reportError: vi.fn() }));

vi.mock("next/headers", () => ({
  cookies: () => Promise.resolve(jar),
  headers: async () => new Headers({ "next-action": "abc" }),
}));
vi.mock("@/lib/hr-passkey-step-up", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/hr-passkey-step-up")>()),
  ...api,
}));
vi.mock("@/lib/report-error", () => report);
const signedIn = () =>
  Promise.resolve({ accessToken: "tok-1", userId: "signed-in" });
vi.mock("@/lib/session", () => ({
  getSession: signedIn,
  requireSession: signedIn,
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
}));

const { redeemPasskeyStepUpAction, startPasskeyStepUpAction } = await import(
  "./passkey-step-up-actions"
);

function from(account: string) {
  const data = new FormData();
  data.set("page_account", account);
  return data;
}

function apiError(status: number) {
  return new AuthApiError(status, "refused", []);
}

async function redirectOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    return (error as Error).message.replace("REDIRECT:", "");
  }
  throw new Error("no redirect");
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("startPasskeyStepUpAction", () => {
  it("keeps the request id in a server-only cookie and leaves for the auth page", async () => {
    api.createPasskeyStepUpRequest.mockResolvedValue({
      auth_url: "https://auth.test/step-up",
      request_id: "req-1",
    });
    api.authPageUrl.mockReturnValue("https://auth.test/step-up#request=req-1");
    const to = await redirectOf(() =>
      startPasskeyStepUpAction("gms", "rates", from("signed-in"))
    );
    expect(to).toBe("https://auth.test/step-up#request=req-1");
    expect(api.createPasskeyStepUpRequest).toHaveBeenCalledWith("tok-1");
    expect(jar.set).toHaveBeenCalledWith(
      "__Host-hr_passkey_step_up",
      "req-1",
      expect.objectContaining({ httpOnly: true, secure: true, path: "/" })
    );
  });

  it("asks for nothing from a page of another account", async () => {
    const to = await redirectOf(() =>
      startPasskeyStepUpAction("gms", "rates", from("somebody-else"))
    );
    expect(to).toBe("/auth/not-done?back=%2Fgms%2Fpayroll%2Frates");
    expect(api.createPasskeyStepUpRequest).not.toHaveBeenCalled();
    expect(jar.set).not.toHaveBeenCalled();
  });

  it("does not leave for an address outside the auth site, and sets no cookie", async () => {
    api.createPasskeyStepUpRequest.mockResolvedValue({
      auth_url: "https://evil.test/step-up",
      request_id: "req-1",
    });
    api.authPageUrl.mockReturnValue(null);
    const to = await redirectOf(() =>
      startPasskeyStepUpAction("gms", "rates", from("signed-in"))
    );
    expect(to).toBe("/gms/payroll/rates?step_up=failed");
    expect(jar.set).not.toHaveBeenCalled();
  });

  it("says a passkey is unavailable when the API refuses (403, or the flag is off)", async () => {
    for (const status of [403, 404]) {
      api.createPasskeyStepUpRequest.mockRejectedValue(apiError(status));
      const to = await redirectOf(() =>
        startPasskeyStepUpAction("gms", "tables", from("signed-in"))
      );
      expect(to).toBe("/gms/payroll/tables?step_up=passkey-unavailable");
    }
    expect(report.reportError).not.toHaveBeenCalled();
  });

  it("reports a server fault and shows the generic failure", async () => {
    api.createPasskeyStepUpRequest.mockRejectedValue(apiError(500));
    const to = await redirectOf(() =>
      startPasskeyStepUpAction("gms", "rates", from("signed-in"))
    );
    expect(to).toBe("/gms/payroll/rates?step_up=failed");
    expect(report.reportError).toHaveBeenCalledOnce();
  });

  it("refuses a slug or section it did not make, without calling the API", async () => {
    expect(
      await redirectOf(() =>
        startPasskeyStepUpAction("../x", "rates", from("signed-in"))
      )
    ).toBe("/");
    expect(
      await redirectOf(() =>
        startPasskeyStepUpAction("gms", "evil", from("signed-in"))
      )
    ).toBe("/");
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
