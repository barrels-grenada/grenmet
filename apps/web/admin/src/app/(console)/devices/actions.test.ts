import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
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

const { createPairingCodeAction, revokeDeviceAction } = await import(
  "./actions"
);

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
  data.set("organisation_id", "org_0123456789abcdef");
  data.set("device_id", "dev_0123456789abcdef");
  return data;
}

const BACK = "/devices?organisation=org_0123456789abcdef&notice=";

beforeEach(() => {
  vi.clearAllMocks();
  gate.requireGate.mockResolvedValue(STAFF);
});

describe("createPairingCodeAction", () => {
  it("returns the code and never puts it in an address or a report", async () => {
    api.createPairingCode.mockResolvedValue({
      code: CODE,
      label: "Terminal 1",
      created_at: "2026-12-21T18:00:00Z",
      expires_at: "2026-12-21T19:00:00Z",
    });
    const result = await createPairingCodeAction(pairForm());
    expect(result).toEqual({
      status: "created",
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

  it("sends an ended session to sign in", async () => {
    api.createPairingCode.mockRejectedValue(failure(401));
    await expect(createPairingCodeAction(pairForm())).rejects.toThrow(
      "/signin?sign_in=expired"
    );
  });
});

describe("revokeDeviceAction", () => {
  it("revokes and comes back with a notice", async () => {
    api.revokeDevice.mockResolvedValue({});
    await expect(revokeDeviceAction(revokeForm())).rejects.toThrow(
      `${BACK}device-revoked`
    );
    expect(api.revokeDevice).toHaveBeenCalledWith(
      "tok",
      "dev_0123456789abcdef"
    );
    expect(nav.revalidatePath).toHaveBeenCalledWith("/devices");
  });

  it("comes back to the page the device was on", async () => {
    api.revokeDevice.mockResolvedValue({});
    const data = revokeForm();
    data.set("page", "2");
    await expect(revokeDeviceAction(data)).rejects.toThrow(
      "/devices?organisation=org_0123456789abcdef&page=2&notice=device-revoked"
    );
  });

  it("refuses a person without the revoke key before calling the API", async () => {
    gate.requireGate.mockResolvedValue(READER);
    await expect(revokeDeviceAction(revokeForm())).rejects.toThrow(
      `${BACK}device-forbidden`
    );
    expect(api.revokeDevice).not.toHaveBeenCalled();
  });

  it.each([
    [failure(403, "step_up_required"), "step-up-required"],
    [failure(403), "device-forbidden"],
    [failure(404), "device-missing"],
    [failure(422), "device-failed"],
    [failure(500), "device-unconfirmed"],
    [new Error("Auth API did not respond"), "device-unconfirmed"],
    [new TypeError("fetch failed"), "device-unconfirmed"],
  ])("maps an API refusal to a fixed notice (%#)", async (error, notice) => {
    api.revokeDevice.mockRejectedValue(error);
    await expect(revokeDeviceAction(revokeForm())).rejects.toThrow(
      `${BACK}${notice}`
    );
  });
});
