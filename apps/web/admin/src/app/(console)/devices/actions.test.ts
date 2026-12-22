import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  cancelPairingCode: vi.fn(),
  createPairingCode: vi.fn(),
  revokeDevice: vi.fn(),
}));
const gate = vi.hoisted(() => ({ requireGate: vi.fn() }));
const report = vi.hoisted(() => ({ reportError: vi.fn() }));
const nav = vi.hoisted(() => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  }),
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/push-agents-api", () => api);
vi.mock("@/lib/staff-gate", () => gate);
vi.mock("@/lib/report-error", () => report);
vi.mock("@barrelsgd/auth", () => ({
  isAuthApiError: (error: unknown) =>
    typeof error === "object" && error !== null && "status" in error,
}));
vi.mock("next/navigation", () => ({ redirect: nav.redirect }));
vi.mock("next/cache", () => ({ revalidatePath: nav.revalidatePath }));

const { cancelPairingCodeAction, createPairingCodeAction, revokeDeviceAction } =
  await import("./actions");

const CODE = "bpc_test-pairing-code-01";
const STAFF = {
  status: "staff",
  accessToken: "tok",
  isSuperuser: true,
  keys: [] as string[],
};
/** Holds the list key only: neither pair nor revoke. */
const READER = {
  ...STAFF,
  isSuperuser: false,
  keys: ["organisations.push_agents.read"],
};

const failure = (status: number, code?: string) =>
  Object.assign(new Error("api"), { status, code });

function pairForm(values: Record<string, string> = {}): FormData {
  const data = new FormData();
  const all = {
    organisation_id: "org_0123456789abcdef",
    label: "Terminal 1",
    minutes: "60",
    ...values,
  };
  for (const [name, value] of Object.entries(all)) data.set(name, value);
  return data;
}

function revokeForm(): FormData {
  const data = new FormData();
  data.set("device_id", "dev_0123456789abcdef");
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
  gate.requireGate.mockResolvedValue(STAFF);
});

describe("createPairingCodeAction", () => {
  it("returns the code and never puts it in an address or a report", async () => {
    api.createPairingCode.mockResolvedValue({
      id: "pair_0123456789abcdef",
      code: CODE,
      label: "Terminal 1",
      created_at: "2026-12-21T18:00:00Z",
      expires_at: "2026-12-21T19:00:00Z",
    });
    const result = await createPairingCodeAction(pairForm());
    expect(result).toEqual({
      status: "created",
      id: "pair_0123456789abcdef",
      code: CODE,
      label: "Terminal 1",
      lifetimeMs: 3_600_000,
      expiresText: expect.stringContaining("15:00"),
    });
    expect(api.createPairingCode).toHaveBeenCalledWith("tok", {
      organisation_id: "org_0123456789abcdef",
      label: "Terminal 1",
      expires_in_minutes: 60,
    });
    expect(nav.redirect).not.toHaveBeenCalled();
    expect(report.reportError).not.toHaveBeenCalled();
  });

  it("refuses a person without the pair key before calling the API", async () => {
    gate.requireGate.mockResolvedValue(READER);
    const result = await createPairingCodeAction(pairForm());
    expect(result).toMatchObject({ status: "refused" });
    expect(api.createPairingCode).not.toHaveBeenCalled();
  });

  it.each<Record<string, string>>([
    { label: "  " },
    { minutes: "5000" },
    { organisation_id: "../x" },
  ])("refuses bad input %o", async (values) => {
    const result = await createPairingCodeAction(pairForm(values));
    expect(result).toMatchObject({ status: "refused" });
    expect(api.createPairingCode).not.toHaveBeenCalled();
  });

  it("asks for a step-up", async () => {
    api.createPairingCode.mockRejectedValue(failure(403, "step_up_required"));
    await expect(createPairingCodeAction(pairForm())).resolves.toEqual({
      status: "step-up",
    });
  });

  it.each([
    [403, "suspended", false],
    [404, "switched off", false],
    [500, "No code is shown", true],
  ])(
    "words a %i and reports only a server fault",
    async (status, words, reported) => {
      api.createPairingCode.mockRejectedValue(failure(status));
      await expect(createPairingCodeAction(pairForm())).resolves.toEqual({
        status: "refused",
        message: expect.stringContaining(words),
      });
      expect(report.reportError).toHaveBeenCalledTimes(reported ? 1 : 0);
    }
  );

  it("says what to do when two-step sign-in is missing", async () => {
    api.createPairingCode.mockRejectedValue(
      Object.assign(failure(403), {
        detail: "superuser_mfa_required: set up two-step verification",
      })
    );
    await expect(createPairingCodeAction(pairForm())).resolves.toEqual({
      status: "refused",
      message: expect.stringContaining("Set up two-step verification"),
    });
  });

  it("sends an ended session to sign in", async () => {
    api.createPairingCode.mockRejectedValue(failure(401));
    await expect(createPairingCodeAction(pairForm())).rejects.toThrow(
      "/signin?sign_in=expired"
    );
  });
});

describe("revokeDeviceAction", () => {
  it("revokes, reads the list again and does not redirect", async () => {
    api.revokeDevice.mockResolvedValue({});
    await expect(revokeDeviceAction(revokeForm())).resolves.toEqual({
      notice: "device-revoked",
    });
    expect(api.revokeDevice).toHaveBeenCalledWith(
      "tok",
      "dev_0123456789abcdef"
    );
    expect(nav.revalidatePath).toHaveBeenCalledWith("/devices");
    expect(nav.redirect).not.toHaveBeenCalled();
  });

  it("refuses a person without the revoke key before calling the API", async () => {
    gate.requireGate.mockResolvedValue(READER);
    await expect(revokeDeviceAction(revokeForm())).resolves.toEqual({
      notice: "device-forbidden",
    });
    expect(api.revokeDevice).not.toHaveBeenCalled();
  });

  it.each([
    [failure(403, "step_up_required"), "step-up-required", false],
    [failure(403), "device-forbidden", false],
    [
      Object.assign(failure(403), { detail: "Set up two-step verification" }),
      "two-step",
      false,
    ],
    [failure(404), "device-missing", false],
    [failure(429), "too-many", false],
    [failure(422), "device-failed", false],
    [failure(500), "unconfirmed", true],
    [new Error("Auth API did not respond"), "unconfirmed", true],
    [new TypeError("fetch failed"), "unconfirmed", true],
  ])(
    "maps an API refusal to a fixed notice (%#)",
    async (error, notice, reread) => {
      api.revokeDevice.mockRejectedValue(error);
      await expect(revokeDeviceAction(revokeForm())).resolves.toEqual({
        notice,
      });
      expect(nav.revalidatePath).toHaveBeenCalledTimes(reread ? 1 : 0);
    }
  );

  it("sends an ended session to sign in", async () => {
    api.revokeDevice.mockRejectedValue(failure(401));
    await expect(revokeDeviceAction(revokeForm())).rejects.toThrow(
      "/signin?sign_in=expired"
    );
  });
});

describe("a code that may have been made", () => {
  it.each([
    ["a timeout", new Error("Auth API did not respond")],
    ["a lost connection", new TypeError("fetch failed")],
    ["an answer that cannot be read", new SyntaxError(`Unexpected: ${CODE}`)],
  ])("reports %s without its content", async (_name, error) => {
    api.createPairingCode.mockRejectedValue(error);
    const result = await createPairingCodeAction(pairForm());
    expect(result).toEqual({
      status: "refused",
      message: expect.stringContaining("No code is shown"),
    });
    expect(report.reportError).toHaveBeenCalledTimes(1);
    const reported = report.reportError.mock.calls[0]?.[0] as Error;
    expect(reported).not.toBe(error);
    expect(`${reported.message} ${reported.stack}`).not.toContain(CODE);
    expect(reported.cause).toBeUndefined();
    expect(nav.revalidatePath).toHaveBeenCalledWith("/devices");
  });

  it("says so after a server error and reads the list again", async () => {
    api.createPairingCode.mockRejectedValue(failure(500));
    await expect(createPairingCodeAction(pairForm())).resolves.toEqual({
      status: "refused",
      message: expect.stringContaining("expire on its own"),
    });
    expect(nav.revalidatePath).toHaveBeenCalledWith("/devices");
  });

  it("asks to wait after too many requests, without a report", async () => {
    api.createPairingCode.mockRejectedValue(failure(429));
    await expect(createPairingCodeAction(pairForm())).resolves.toEqual({
      status: "refused",
      message: expect.stringContaining("Wait a minute"),
    });
    expect(report.reportError).not.toHaveBeenCalled();
    expect(nav.revalidatePath).not.toHaveBeenCalled();
  });
});

describe("cancelPairingCodeAction", () => {
  const form = (id = "pair_0123456789abcdef") => {
    const data = new FormData();
    data.set("code_id", id);
    return data;
  };

  it("cancels, and leaves the list as it is", async () => {
    api.cancelPairingCode.mockResolvedValue({});
    await expect(cancelPairingCodeAction(form())).resolves.toEqual({
      notice: "code-cancelled",
    });
    expect(api.cancelPairingCode).toHaveBeenCalledWith(
      "tok",
      "pair_0123456789abcdef"
    );
    expect(nav.revalidatePath).not.toHaveBeenCalled();
  });

  it("refuses without the revoke key, or with a bad id, before calling the API", async () => {
    await expect(cancelPairingCodeAction(form("../x"))).resolves.toEqual({
      notice: "code-missing",
    });
    // Making codes does not carry cancelling them.
    gate.requireGate.mockResolvedValue({
      ...READER,
      keys: [...READER.keys, "organisations.push_agents.pair"],
    });
    await expect(cancelPairingCodeAction(form())).resolves.toEqual({
      notice: "code-forbidden",
    });
    expect(api.cancelPairingCode).not.toHaveBeenCalled();
  });

  it.each([
    [failure(403, "step_up_required"), "step-up-required", 0],
    [failure(403), "code-forbidden", 0],
    [failure(404), "code-missing", 0],
    [failure(409), "code-used", 0],
    [failure(410), "code-ended", 0],
    [failure(429), "too-many", 0],
    [failure(422), "code-failed", 1],
    [failure(500), "unconfirmed", 1],
    [new TypeError("fetch failed"), "unconfirmed", 1],
  ])(
    "maps a refusal to a fixed notice (%#)",
    async (error, notice, reports) => {
      api.cancelPairingCode.mockRejectedValue(error);
      await expect(cancelPairingCodeAction(form())).resolves.toEqual({
        notice,
      });
      expect(report.reportError).toHaveBeenCalledTimes(reports);
    }
  );

  it("sends an ended session to sign in", async () => {
    api.cancelPairingCode.mockRejectedValue(failure(401));
    await expect(cancelPairingCodeAction(form())).rejects.toThrow(
      "/signin?sign_in=expired"
    );
  });
});
