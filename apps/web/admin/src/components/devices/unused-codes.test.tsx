import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ listUnusedCodes: vi.fn() }));
const actions = vi.hoisted(() => ({
  cancelPairingCodeAction: vi.fn(),
  createPairingCodeAction: vi.fn(),
}));
const report = vi.hoisted(() => ({ reportError: vi.fn() }));
vi.mock("@/lib/push-agents-api", () => api);
vi.mock("@/app/(console)/devices/actions", () => actions);
vi.mock("@/lib/report-error", () => report);
vi.mock("@/app/(console)/step-up-actions", () => ({
  redeemPasskeyStepUpAction: vi.fn(),
  startPasskeyStepUpAction: vi.fn(),
  verifyStepUpAction: vi.fn(),
}));
vi.mock("next/navigation", () => ({ unstable_rethrow: () => undefined }));

const { UnusedCodesSection } = await import("./unused-codes-section");
const { PairingCodeForm } = await import("./pairing-code-form");

const TRIGGER = /^Cancel code for Gate tablet, made /u;
const NONE = "No code is waiting to be used.";
const CODE = "bpc_test-pairing-code-01";
const ID = "pair_0123456789abcdef";

function code(extra: Record<string, unknown> = {}) {
  return {
    id: ID,
    organisation_id: "org_1",
    label: "Gate tablet",
    created_at: "2026-12-22T10:00:00Z",
    expires_at: "2026-12-22T11:00:00Z",
    ...extra,
  };
}

function section(canCancel = true) {
  return UnusedCodesSection({
    accessToken: "tok",
    canCancel,
    organisationId: "org_1",
    organisationName: "Example Airfield",
  });
}

async function openDialog() {
  const button = screen.getByRole("button", { name: TRIGGER });
  button.focus();
  fireEvent.click(button);
  const dialog = await screen.findByRole("alertdialog");
  await waitFor(() =>
    expect(dialog.contains(document.activeElement)).toBe(true)
  );
  return dialog;
}

async function confirm() {
  await openDialog();
  fireEvent.click(screen.getByRole("button", { name: "Cancel code" }));
}

const row = () => document.getElementById(`code-${ID}`);

beforeEach(() => {
  vi.clearAllMocks();
  api.listUnusedCodes.mockResolvedValue({ data: [code()], count: 1 });
  actions.cancelPairingCodeAction.mockResolvedValue({
    notice: "code-cancelled",
  });
});

describe("unused codes", () => {
  it("names the code and its organisation before anything is sent", async () => {
    render(await section());
    expect(row()).toHaveTextContent("Works until");
    const dialog = await openDialog();
    expect(dialog).toHaveTextContent("Cancel the code for Gate tablet?");
    expect(dialog).toHaveTextContent("Organisation: Example Airfield");
    fireEvent.click(screen.getByRole("button", { name: "Keep it" }));
    await waitFor(() =>
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument()
    );
    expect(actions.cancelPairingCodeAction).not.toHaveBeenCalled();
  });

  it("cancels once, says so in the row and leaves the focus there", async () => {
    render(await section());
    await confirm();
    expect(await screen.findByRole("status")).toHaveTextContent(
      "The code is cancelled."
    );
    expect(actions.cancelPairingCodeAction).toHaveBeenCalledTimes(1);
    const sent = actions.cancelPairingCodeAction.mock.calls[0]?.[0] as FormData;
    expect(sent.get("code_id")).toBe(ID);
    await waitFor(() => expect(row()).toHaveFocus());
    expect(
      screen.queryByRole("button", { name: TRIGGER })
    ).not.toBeInTheDocument();
    expect(screen.getByText("Cancelled")).toBeInTheDocument();
    expect(row()).not.toHaveTextContent("Works until");
  });

  it.each([
    ["code-used", "already paired a device"],
    ["code-ended", "no longer works"],
    ["unconfirmed", "couldn't confirm it"],
    ["too-many", "Wait a minute"],
  ])("keeps the button after %s", async (notice, words) => {
    actions.cancelPairingCodeAction.mockResolvedValue({ notice });
    render(await section());
    await confirm();
    expect(await screen.findByRole("alert")).toHaveTextContent(words);
    expect(screen.getByText("Unused")).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: TRIGGER })
    ).toBeInTheDocument();
  });

  it("asks for the authenticator code at the row", async () => {
    actions.cancelPairingCodeAction.mockResolvedValue({
      notice: "step-up-required",
    });
    render(await section());
    await confirm();
    const input = await screen.findByLabelText("Authenticator code");
    expect(row()).toContainElement(input);
  });

  it("takes an open code off the screen when that code is cancelled", async () => {
    actions.createPairingCodeAction.mockResolvedValue({
      status: "created",
      id: ID,
      code: CODE,
      lifetimeMs: 3_600_000,
      expiresText: "15:00",
      label: "Gate tablet",
    });
    render(
      <>
        <PairingCodeForm
          organisationId="org_1"
          organisationName="Example Airfield"
        />
        {await section()}
      </>
    );
    fireEvent.change(screen.getByLabelText("What the device is"), {
      target: { value: "Gate tablet" },
    });
    await act(() => {
      fireEvent.submit(
        screen
          .getByRole("button", { name: "Make pairing code" })
          .closest("form") as HTMLFormElement
      );
      return Promise.resolve();
    });
    expect(screen.getByText(CODE)).toBeInTheDocument();
    expect(screen.getByRole("region")).toHaveTextContent(
      "Organisation: Example Airfield"
    );
    await confirm();
    await waitFor(() =>
      expect(screen.queryByText(CODE)).not.toBeInTheDocument()
    );
    await waitFor(() => expect(row()).toHaveFocus());
  });

  it("offers a reader no button", async () => {
    render(await section(false));
    expect(row()).toHaveTextContent("Gate tablet");
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("says when there are none and when more exist than are shown", async () => {
    api.listUnusedCodes.mockResolvedValue({ data: [], count: 0 });
    const view = render(await section());
    expect(screen.getByText(NONE)).toBeInTheDocument();
    api.listUnusedCodes.mockResolvedValue({ data: [code()], count: 4 });
    view.rerender(await section());
    expect(view.container).toHaveTextContent("3 more are not listed");
  });

  it("never shows a failed read as none", async () => {
    api.listUnusedCodes.mockRejectedValue(new TypeError("offline"));
    render(await section());
    expect(screen.getByRole("alert")).toHaveTextContent("could not be loaded");
    expect(screen.queryByText(NONE)).not.toBeInTheDocument();
    expect(report.reportError).toHaveBeenCalledTimes(1);
  });
});
