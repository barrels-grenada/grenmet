import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  cancelPairingCode: vi.fn(),
  createPairingCode: vi.fn(),
  listUnusedCodes: vi.fn(),
  revokeDevice: vi.fn(),
}));
const gate = vi.hoisted(() => ({ requireGate: vi.fn() }));
const cache = vi.hoisted(() => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/push-agents-api", () => api);
vi.mock("@/lib/staff-gate", () => gate);
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("next/cache", () => cache);
vi.mock("@barrelsgd/auth", () => ({
  isAuthApiError: (error: unknown) =>
    typeof error === "object" && error !== null && "status" in error,
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  },
  unstable_rethrow: () => undefined,
}));
vi.mock("@/app/(console)/step-up-actions", () => ({
  redeemPasskeyStepUpAction: vi.fn(),
  startPasskeyStepUpAction: vi.fn(),
  verifyStepUpAction: vi.fn(),
}));

const { UnusedCodesSection } = await import("./unused-codes-section");
const { cancelPairingCodeAction } = await import(
  "@/app/(console)/devices/actions"
);

const TRIGGER = /^Cancel code for Gate tablet/u;
const STAFF = {
  status: "staff",
  accessToken: "tok",
  isSuperuser: true,
  keys: [] as string[],
};

async function renderSection(count = 1) {
  const data = Array.from({ length: count }, () => ({
    id: "pair_0123456789abcdef",
    organisation_id: "org_1",
    label: "Gate tablet",
    created_at: "2026-12-22T10:00:00Z",
    expires_at: "2026-12-22T11:00:00Z",
  }));
  api.listUnusedCodes.mockResolvedValue({ data, count });
  render(
    await UnusedCodesSection({ accessToken: "tok", organisationId: "org_1" })
  );
}

async function confirm() {
  fireEvent.click(screen.getByRole("button", { name: TRIGGER }));
  await screen.findByRole("alertdialog");
  fireEvent.click(screen.getByRole("button", { name: "Cancel code" }));
}

const form = () => {
  const data = new FormData();
  data.set("code_id", "pair_0123456789abcdef");
  return data;
};

beforeEach(() => {
  vi.clearAllMocks();
  gate.requireGate.mockResolvedValue(STAFF);
  api.cancelPairingCode.mockResolvedValue({});
});

describe("unused codes", () => {
  it("cancels once after the confirm and leaves the focus on the row", async () => {
    await renderSection();
    await confirm();
    expect(await screen.findByRole("status")).toHaveTextContent(
      "The code is cancelled."
    );
    expect(api.cancelPairingCode).toHaveBeenCalledTimes(1);
    expect(api.cancelPairingCode).toHaveBeenCalledWith(
      "tok",
      "pair_0123456789abcdef"
    );
    await waitFor(() => expect(screen.getByRole("listitem")).toHaveFocus());
    expect(
      screen.queryByRole("button", { name: TRIGGER })
    ).not.toBeInTheDocument();
    expect(cache.revalidatePath).not.toHaveBeenCalled();
  });

  it("asks for the code at the row when the sign-in is not recent", async () => {
    api.cancelPairingCode.mockRejectedValue({
      status: 403,
      code: "step_up_required",
      detail: "Step up",
    });
    await renderSection();
    await confirm();
    expect(
      await screen.findByLabelText("Authenticator code")
    ).toBeInTheDocument();
  });

  it("says none, and never shows a failed read as none", async () => {
    await renderSection(0);
    expect(screen.getByText("No unused pairing codes.")).toBeInTheDocument();
    api.listUnusedCodes.mockRejectedValue(new TypeError("offline"));
    render(
      await UnusedCodesSection({ accessToken: "tok", organisationId: "org_1" })
    );
    expect(screen.getByRole("alert")).toHaveTextContent("could not be loaded");
  });

  it.each([
    [404, "code-missing"],
    [409, "code-used"],
    [403, "code-forbidden"],
    [422, "code-failed"],
    [500, "device-unconfirmed"],
  ])("answers a %s with %s", async (status, notice) => {
    api.cancelPairingCode.mockRejectedValue({ status, detail: "no" });
    expect(await cancelPairingCodeAction(form())).toEqual({ notice });
  });

  it("refuses without the pair key and calls nothing", async () => {
    gate.requireGate.mockResolvedValue({
      ...STAFF,
      isSuperuser: false,
      keys: ["organisations.push_agents.read"],
    });
    expect(await cancelPairingCodeAction(form())).toEqual({
      notice: "code-forbidden",
    });
    expect(api.cancelPairingCode).not.toHaveBeenCalled();
  });
});
