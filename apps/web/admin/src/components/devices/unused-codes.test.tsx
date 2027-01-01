import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ listUnusedCodes: vi.fn() }));
const actions = vi.hoisted(() => ({ cancelPairingCodeAction: vi.fn() }));
vi.mock("@/lib/push-agents-api", () => api);
vi.mock("@/app/(console)/devices/actions", () => actions);
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("@/app/(console)/step-up-actions", () => ({
  startPasskeyStepUpAction: vi.fn(),
  verifyStepUpAction: vi.fn(),
}));
vi.mock("next/navigation", () => ({ unstable_rethrow: vi.fn() }));

const { UnusedCodesSection } = await import("./unused-codes-section");

const EXPIRES = /^Expires /u;
const ID = "pair_0123456789abcdef";
const ORGANISATION = "org_0123456789abcdef";
const CODE = "bpc_test-pairing-code-01";
const TRIGGER = /^Cancel code for Gate tablet/u;

function section(canCancel = true) {
  return UnusedCodesSection({
    accessToken: "tok",
    canCancel,
    devicePage: 2,
    organisationId: ORGANISATION,
    page: 1,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  api.listUnusedCodes.mockResolvedValue({
    count: 101,
    data: [
      {
        id: ID,
        label: "Gate tablet",
        created_at: "2026-12-22T10:00:00Z",
        expires_at: "2026-12-22T11:00:00Z",
        code: CODE,
      },
    ],
  });
});

it("lists the selected organisation's unused codes without their values", async () => {
  render(await section(false));
  expect(api.listUnusedCodes).toHaveBeenCalledWith("tok", ORGANISATION, 1);
  expect(screen.getByText("Gate tablet")).toBeInTheDocument();
  expect(screen.getByText(EXPIRES)).toBeInTheDocument();
  expect(screen.queryByText(CODE)).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: TRIGGER })).toBeNull();
  expect(screen.getByRole("link", { name: "Go to next page" })).toHaveAttribute(
    "href",
    `/devices?organisation=${ORGANISATION}&page=2&codes_page=2#codes-heading`
  );
});

it("cancels only after confirmation and shows the result in the row", async () => {
  actions.cancelPairingCodeAction.mockResolvedValue({ status: "cancelled" });
  render(await section());
  fireEvent.click(screen.getByRole("button", { name: TRIGGER }));
  await screen.findByRole("alertdialog");
  expect(actions.cancelPairingCodeAction).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Cancel code" }));

  expect(await screen.findByRole("status")).toHaveTextContent("is cancelled");
  expect(actions.cancelPairingCodeAction).toHaveBeenCalledOnce();
  const sent = actions.cancelPairingCodeAction.mock.calls[0]?.[0] as FormData;
  expect(sent.get("code_id")).toBe(ID);
  expect(screen.queryByRole("button", { name: TRIGGER })).toBeNull();
});
