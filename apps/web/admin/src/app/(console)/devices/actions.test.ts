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
const CODE_ID = "pair_0123456789abcdef";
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
    use: "other",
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
      code: CODE,
      id: CODE_ID,
      label: "Terminal 1",
      created_at: "2026-12-21T18:00:00Z",
      expires_at: "2026-12-21T19:00:00Z",
    });
    const result = await createPairingCodeAction(pairForm());
    expect(result).toEqual({
      status: "created",
      code: CODE,
      id: CODE_ID,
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
    expect(nav.revalidatePath).toHaveBeenCalledWith("/devices");
    expect(report.reportError).not.toHaveBeenCalled();
  });

  it("makes a code for one station and says which", async () => {
    api.createPairingCode.mockResolvedValue({
      binding_id: "AWS-1",
      code: CODE,
      label: "Terminal 1",
      created_at: "2026-12-21T18:00:00Z",
      expires_at: "2026-12-21T19:00:00Z",
    });
    const result = await createPairingCodeAction(
      pairForm({ station: "AWS-1", use: "station_readings" })
    );
    expect(result).toMatchObject({ station: "AWS-1", status: "created" });
    expect(api.createPairingCode).toHaveBeenCalledWith("tok", {
      organisation_id: "org_0123456789abcdef",
      label: "Terminal 1",
      expires_in_minutes: 60,
      purpose: "station_readings",
      binding_id: "AWS-1",
    });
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
    { use: "" },
    { station: "a/b", use: "station_readings" },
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
    [500, "Try again", true],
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

describe("cancelPairingCodeAction", () => {
  function form(codeId = CODE_ID) {
    const data = new FormData();
    data.set("code_id", codeId);
    return data;
  }

  it("cancels the selected code for a staff account with the revoke key", async () => {
    gate.requireGate.mockResolvedValue({
      ...READER,
      keys: [...READER.keys, "organisations.push_agents.revoke"],
    });
    api.cancelPairingCode.mockResolvedValue({});
    await expect(cancelPairingCodeAction(form())).resolves.toEqual({
      status: "cancelled",
    });
    expect(api.cancelPairingCode).toHaveBeenCalledExactlyOnceWith(
      "tok",
      CODE_ID
    );
  });

  it("refuses a reader and a malformed code ID before calling the API", async () => {
    gate.requireGate.mockResolvedValueOnce(READER);
    await expect(cancelPairingCodeAction(form())).resolves.toMatchObject({
      status: "failed",
    });
    await expect(
      cancelPairingCodeAction(form("../invalid"))
    ).resolves.toMatchObject({ status: "failed" });
    expect(api.cancelPairingCode).not.toHaveBeenCalled();
  });

  it("asks for a fresh code when the API requires it", async () => {
    api.cancelPairingCode.mockRejectedValue(failure(403, "step_up_required"));
    await expect(cancelPairingCodeAction(form())).resolves.toEqual({
      status: "step-up",
    });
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
      "device-two-step",
      false,
    ],
    [failure(404), "device-missing", false],
    [failure(422), "device-failed", false],
    [failure(500), "device-unconfirmed", true],
    [new Error("Auth API did not respond"), "device-unconfirmed", true],
    [new TypeError("fetch failed"), "device-unconfirmed", true],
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
